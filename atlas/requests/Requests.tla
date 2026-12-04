------------------------------ MODULE Requests ------------------------------
(* Sunlo phrase requests: one request by A, the two people's upvotes on it, *)
(* one comment on it by B, and one phrase link on that comment.             *)
(* Db guards are enforced by Postgres: row-level security and triggers.     *)
(* Untested guards exist only in the app's screens.                         *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES req, upA, upB, count, com, link, kindB
vars == <<req, upA, upB, count, com, link, kindB>>

Rows == {"none", "live", "deleted"}
Votes == {"none", "on", "off"}

TypeOK ==
    /\ req \in Rows
    /\ upA \in Votes
    /\ upB \in Votes
    /\ count \in {"right", "wrong"}
    /\ com \in Rows
    /\ link \in Rows
    /\ kindB \in {"guest", "member"}

\* Foreign keys.
UpvoteNeedsRequest == req = "none" => (upA = "none" /\ upB = "none")
CommentNeedsRequest == req = "none" => com = "none"
LinkNeedsComment == com = "none" => link = "none"
CountNeedsRequest == req = "none" => count = "right"

DBOk ==
    /\ UpvoteNeedsRequest
    /\ CommentNeedsRequest
    /\ LinkNeedsComment
    /\ CountNeedsRequest

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ req = "none"
    /\ upA = "none"
    /\ upB = "none"
    /\ count = "right"
    /\ com = "none"
    /\ link = "none"
    /\ kindB = "guest"

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<req, upA, upB, count, com, link>>

\* The auto-upvote trigger gives the requester the first vote.
PostA ==
    /\ req = "none"
    /\ req' = "live"
    /\ upA' = "on"
    /\ UNCHANGED <<upB, count, com, link, kindB>>

DeleteRequestA ==
    /\ req # "none"
    /\ Db(req = "live")  \* A removed request can no longer be changed by its owner.
    /\ req' = "deleted"
    /\ UNCHANGED <<upA, upB, count, com, link, kindB>>

UpvoteA ==
    /\ Untested(req # "deleted")  \* The app stops showing a removed request, so its upvote button is gone.
    /\ upA' = "on"
    /\ UNCHANGED <<req, upB, count, com, link, kindB>>
    /\ Commit

UpvoteB ==
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Untested(req # "deleted")  \* The app stops showing a removed request, so its upvote button is gone.
    /\ upB' = "on"
    /\ UNCHANGED <<req, upA, count, com, link, kindB>>
    /\ Commit

UnvoteA ==
    /\ upA = "on"
    /\ upA' = "off"
    /\ UNCHANGED <<req, upB, count, com, link, kindB>>

UnvoteB ==
    /\ upB = "on"
    /\ upB' = "off"
    /\ UNCHANGED <<req, upA, count, com, link, kindB>>

CommentB ==
    /\ com = "none"
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Untested(req # "deleted")  \* The app stops showing a removed request, so its comment box is gone.
    /\ com' = "live"
    /\ UNCHANGED <<req, upA, upB, count, link, kindB>>
    /\ Commit

CommentPhraseB ==
    /\ com = "none"
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Untested(req # "deleted")  \* The app stops showing a removed request, so its comment box is gone.
    /\ com' = "live"
    /\ link' = "live"
    /\ UNCHANGED <<req, upA, upB, count, kindB>>
    /\ Commit

AttachB ==
    /\ link = "none"
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Untested(com # "deleted")  \* The app offers no edit button on a removed comment.
    /\ link' = "live"
    /\ UNCHANGED <<req, upA, upB, count, com, kindB>>
    /\ Commit

DetachB ==
    /\ link = "live"
    /\ link' = "deleted"
    /\ UNCHANGED <<req, upA, upB, count, com, kindB>>

\* The cascade trigger flags the comment's links in the same statement.
DeleteCommentB ==
    /\ com = "live"
    /\ com' = "deleted"
    /\ link' = IF link = "live" THEN "deleted" ELSE link
    /\ UNCHANGED <<req, upA, upB, count, kindB>>

Next ==
    \/ SignUpB
    \/ PostA \/ DeleteRequestA
    \/ UpvoteA \/ UpvoteB
    \/ UnvoteA \/ UnvoteB
    \/ CommentB \/ CommentPhraseB
    \/ AttachB \/ DetachB
    \/ DeleteCommentB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* The number shown on a request is the number of people upvoting it.
CountIsRight == count = "right"

\* A removed comment shows no phrases.
LinksDieWithComment == com = "deleted" => link # "live"

\* A guest has never voted or commented.
GuestsStaySilent == kindB = "guest" => (upB = "none" /\ com = "none")

=============================================================================
