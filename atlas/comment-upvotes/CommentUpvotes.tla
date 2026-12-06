---------------------------- MODULE CommentUpvotes ----------------------------
(* Sunlo comment upvotes: B's phrase request, B's comment on it (top level  *)
(* or a reply under another comment of B's), A's and B's upvotes on B's comment, and   *)
(* whether the comment's upvote_count matches its live upvotes. A comment   *)
(* value says where it sits and whether it was removed: "replyGone" is a    *)
(* removed reply.                                                           *)
(* Db guards are enforced by Postgres: row-level security, constraints and  *)
(* triggers. Untested guards exist only in the app's screens.               *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES req, com, upA, upB, count, kindA
vars == <<req, com, upA, upB, count, kindA>>

Votes == {"none", "on", "off"}
Live == {"top", "reply"}

TypeOK ==
    /\ req \in {"live", "deleted"}
    /\ com \in {"none", "top", "reply", "topGone", "replyGone"}
    /\ upA \in Votes
    /\ upB \in Votes
    /\ count \in {"right", "wrong"}
    /\ kindA \in {"guest", "member"}

\* comment_upvote_comment_id_fkey: an upvote needs its comment.
UpvoteNeedsComment == com = "none" => (upA = "none" /\ upB = "none")
CountNeedsComment == com = "none" => count = "right"

DBOk ==
    /\ UpvoteNeedsComment
    /\ CountNeedsComment

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ req = "live"
    /\ com = "none"
    /\ upA = "none"
    /\ upB = "none"
    /\ count = "right"
    /\ kindA = "guest"

\* A's anonymous session for the coach, before A signs up, stands for a guest.
SignUpA ==
    /\ kindA = "guest"
    /\ kindA' = "member"
    /\ UNCHANGED <<req, com, upA, upB, count>>

DeleteRequestB ==
    /\ req = "live"
    /\ req' = "deleted"
    /\ UNCHANGED <<com, upA, upB, count, kindA>>

\* create_comment_with_phrases inserts the comment and B's own upvote.
CommentB ==
    /\ com = "none"
    /\ Untested(req = "live")  \* The app stops showing a removed request, so its comment box is gone.
    /\ com' = "top"
    /\ upB' = "on"
    /\ UNCHANGED <<req, upA, count, kindA>>

ReplyB ==
    /\ com = "none"
    /\ Untested(req = "live")  \* The app stops showing a removed request, so its reply box is gone.
    /\ com' = "reply"
    /\ upB' = "on"
    /\ UNCHANGED <<req, upA, count, kindA>>

\* blank_removed_comment empties the content; the upvotes stay.
RemoveCommentB ==
    /\ com \in Live
    /\ com' = IF com = "top" THEN "topGone" ELSE "replyGone"
    /\ UNCHANGED <<req, upA, upB, count, kindA>>

\* The thumb on a comment A's client holds no upvote row for: an upsert,
\* which also revives a removed row the client has not loaded.
UpvoteA ==
    /\ Db(kindA = "member")  \* Guests cannot add public content.
    /\ Untested(req = "live")  \* The app stops showing a removed request.
    /\ Untested(com # "topGone")  \* A removed top-level comment shows a notice and no thumb; a removed reply still shows one.
    /\ Untested(upA = "none")  \* The client upserts only when its copy has no row for the comment; otherwise it flips deleted.
    /\ upA' = "on"
    /\ UNCHANGED <<req, com, upB, count, kindA>>
    /\ Commit

\* The thumb on a comment A has an upvote row for: flip deleted.
UnvoteA ==
    /\ upA = "on"
    /\ Untested(req = "live")  \* The app stops showing a removed request.
    /\ Untested(com # "topGone")  \* A removed top-level comment shows no thumb.
    /\ upA' = "off"
    /\ UNCHANGED <<req, com, upB, count, kindA>>

RevoteA ==
    /\ upA = "off"
    /\ Untested(req = "live")  \* The app stops showing a removed request.
    /\ Untested(com # "topGone")  \* A removed top-level comment shows no thumb.
    /\ upA' = "on"
    /\ UNCHANGED <<req, com, upB, count, kindA>>

UnvoteB ==
    /\ upB = "on"
    /\ Untested(req = "live")  \* The app stops showing a removed request.
    /\ Untested(com # "topGone")  \* A removed top-level comment shows no thumb.
    /\ upB' = "off"
    /\ UNCHANGED <<req, com, upA, count, kindA>>

RevoteB ==
    /\ upB = "off"
    /\ Untested(req = "live")  \* The app stops showing a removed request.
    /\ Untested(com # "topGone")  \* A removed top-level comment shows no thumb.
    /\ upB' = "on"
    /\ UNCHANGED <<req, com, upA, count, kindA>>

Next ==
    \/ SignUpA \/ DeleteRequestB
    \/ CommentB \/ ReplyB \/ RemoveCommentB
    \/ UpvoteA \/ UnvoteA \/ RevoteA
    \/ UnvoteB \/ RevoteB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* upvote_count stays in step (checked Ideal item, docs/state-machines.md
\* section 9).
CountIsRight == count = "right"

\* A guest has never upvoted (docs/database.md: anonymous users write their
\* own user_ tables and nothing else).
GuestsStaySilent == kindA = "guest" => upA = "none"

=============================================================================
