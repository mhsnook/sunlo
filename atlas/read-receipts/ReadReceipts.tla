---------------------------- MODULE ReadReceipts ----------------------------
(* Sunlo read receipts: one chat message from A to B, one notification for  *)
(* B about something A did, and whether A and B are friends.                *)
(* The notification comes from the trigger notify_on_translation: A adds a  *)
(* translation to a phrase B added. Clients cannot insert notifications.    *)
(* Db guards are enforced by Postgres: row-level security.                  *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES fr, msg, nt
vars == <<fr, msg, nt>>

Receipts == {"none", "unread", "read"}

TypeOK ==
    /\ fr \in {"friends", "apart"}
    /\ msg \in Receipts
    /\ nt \in Receipts

\* No constraint of the tables reads these variables. The checks that a
\* message has two different people and that nobody notifies themselves
\* hold for every row the model follows.
DBOk == TRUE

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ fr = "friends"
    /\ msg = "none"
    /\ nt = "none"

UnfriendA ==
    /\ fr = "friends"
    /\ fr' = "apart"
    /\ UNCHANGED <<msg, nt>>

SendA ==
    /\ msg = "none"
    /\ Db(fr = "friends")  \* The insert policy calls are_friends.
    /\ msg' = "unread"
    /\ UNCHANGED <<fr, nt>>

\* The chat page marks the friend's unread messages read whatever the
\* friendship's status is, so ReadB has no guard on fr.
ReadB ==
    /\ msg # "none"
    /\ Untested(msg = "unread")  \* markChatRead sends only the friend's messages whose read_at is null; the update policy would stamp a read message again.
    /\ msg' = "read"
    /\ UNCHANGED <<fr, nt>>

TranslateA ==
    /\ nt = "none"
    /\ nt' = "unread"
    /\ UNCHANGED <<fr, msg>>

ReadNoticeB ==
    /\ nt # "none"
    /\ Untested(nt = "unread")  \* The notification list marks a notification read only while it is unread; the update policy would stamp a read one again.
    /\ nt' = "read"
    /\ UNCHANGED <<fr, msg>>

Next ==
    \/ UnfriendA
    \/ SendA \/ ReadB
    \/ TranslateA \/ ReadNoticeB

----------------------------------------------------------------------------

=============================================================================
