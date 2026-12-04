------------------------------ MODULE Playlists ------------------------------
(* Sunlo playlists: one playlist by A, one phrase link on it, and the two   *)
(* people's upvotes. A link value names who added it: "liveB" is a link B   *)
(* added to A's playlist.                                                   *)
(* Db guards are enforced by Postgres: row-level security and triggers.     *)
(* Untested guards exist only in the app's screens.                         *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES pl, link, upA, upB, count, kindB
vars == <<pl, link, upA, upB, count, kindB>>

Rows == {"none", "live", "deleted"}
Links == {"none", "liveA", "deletedA", "liveB", "deletedB"}
Votes == {"none", "on", "off"}

TypeOK ==
    /\ pl \in Rows
    /\ link \in Links
    /\ upA \in Votes
    /\ upB \in Votes
    /\ count \in {"right", "wrong"}
    /\ kindB \in {"guest", "member"}

\* Foreign keys.
UpvoteNeedsPlaylist == pl = "none" => (upA = "none" /\ upB = "none")
LinkNeedsPlaylist == pl = "none" => link = "none"
CountNeedsPlaylist == pl = "none" => count = "right"

DBOk ==
    /\ UpvoteNeedsPlaylist
    /\ LinkNeedsPlaylist
    /\ CountNeedsPlaylist

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ pl = "none"
    /\ link = "none"
    /\ upA = "none"
    /\ upB = "none"
    /\ count = "right"
    /\ kindB = "guest"

SignUpB ==
    /\ kindB = "guest"
    /\ kindB' = "member"
    /\ UNCHANGED <<pl, link, upA, upB, count>>

\* create_playlist_with_links gives the creator the first upvote.
CreateA ==
    /\ pl = "none"
    /\ pl' = "live"
    /\ upA' = "on"
    /\ UNCHANGED <<link, upB, count, kindB>>

CreateWithPhraseA ==
    /\ pl = "none"
    /\ pl' = "live"
    /\ upA' = "on"
    /\ link' = "liveA"
    /\ UNCHANGED <<upB, count, kindB>>

DeleteA ==
    /\ pl # "none"
    /\ Db(pl = "live")  \* The update policy matches only a live playlist, so a removed one stays as it is.
    /\ pl' = "deleted"
    /\ UNCHANGED <<link, upA, upB, count, kindB>>

\* The owner's page still offers "Add phrase" on a removed playlist.
LinkA ==
    /\ link = "none"
    /\ link' = "liveA"
    /\ UNCHANGED <<pl, upA, upB, count, kindB>>
    /\ Commit

UnlinkA ==
    /\ link \in {"liveA", "liveB"}
    /\ Db(link = "liveA")  \* The update policy lets only the person who added a link change it.
    /\ link' = IF link = "liveA" THEN "deletedA" ELSE "deletedB"
    /\ UNCHANGED <<pl, upA, upB, count, kindB>>

UpvoteA ==
    /\ upA' = "on"
    /\ UNCHANGED <<pl, link, upB, count, kindB>>
    /\ Commit

UpvoteB ==
    /\ Db(kindB = "member")  \* Guests cannot add public content.
    /\ Untested(pl # "deleted")  \* B's client drops a removed playlist on its next fetch, since the read policy hides it from all but its owner. phrase_playlist is not on realtime, so a copy B already loaded still shows the button.
    /\ upB' = "on"
    /\ UNCHANGED <<pl, link, upA, count, kindB>>
    /\ Commit

UnvoteA ==
    /\ upA = "on"
    /\ upA' = "off"
    /\ UNCHANGED <<pl, link, upB, count, kindB>>

UnvoteB ==
    /\ upB = "on"
    /\ upB' = "off"
    /\ UNCHANGED <<pl, link, upA, count, kindB>>

Next ==
    \/ SignUpB
    \/ CreateA \/ CreateWithPhraseA \/ DeleteA
    \/ LinkA \/ UnlinkA
    \/ UpvoteA \/ UpvoteB
    \/ UnvoteA \/ UnvoteB

----------------------------------------------------------------------------
(* What we want to be true.                                                 *)

\* The number shown on a playlist is the number of people upvoting it.
CountIsRight == count = "right"

\* Only a playlist's owner chooses its phrases.
OwnerChoosesPhrases == link \notin {"liveB", "deletedB"}

\* A guest has never voted or added a phrase.
GuestsStaySilent == kindB = "guest" => (upB = "none" /\ link \notin {"liveB", "deletedB"})

=============================================================================
