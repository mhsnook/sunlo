----------------------------- MODULE MessageTags -----------------------------
(* Sunlo message tags: one message_tag, one message, and the               *)
(* message_tag_link rows that join them. Only admins write these tables,   *)
(* from the admin messages pages and the admin request page, which share    *)
(* the same hooks. At most one link of the pair is live; gone says whether  *)
(* a removed one exists.                                                    *)
(* Db guards are enforced by Postgres: row-level security and constraints.  *)
(* Untested guards exist only in the app's screens.                         *)

CONSTANT Off    \* subset of {"db", "tested", "untested"}: defenses switched off

VARIABLES tag, live, gone
vars == <<tag, live, gone>>

TypeOK ==
    /\ tag \in {"none", "live", "archived"}
    /\ live \in {"no", "yes"}
    /\ gone \in {"no", "yes"}

\* message_tag_link_tag_slug_fkey: a link needs its tag.
LinkNeedsTag == tag = "none" => (live = "no" /\ gone = "no")

DBOk ==
    /\ LinkNeedsTag

Db(p)       == "db" \in Off \/ p
Tested(p)   == "tested" \in Off \/ p
Untested(p) == "untested" \in Off \/ p

\* Must be the last conjunct of an action: it reads every primed variable.
Commit == "db" \in Off \/ DBOk'

Init ==
    /\ tag = "none"
    /\ live = "no"
    /\ gone = "no"

CreateTagAdmin ==
    /\ Db(tag = "none")  \* message_tag_pkey allows one tag per slug.
    /\ tag' = "live"
    /\ UNCHANGED <<live, gone>>

\* The tag list's archive button sends the flag its copy of the tag implies.
ArchiveTagAdmin ==
    /\ tag = "live"
    /\ tag' = "archived"
    /\ UNCHANGED <<live, gone>>

RestoreTagAdmin ==
    /\ tag = "archived"
    /\ tag' = "live"
    /\ UNCHANGED <<live, gone>>

\* attachMessageTag: a new link row, never a restore.
AttachAdmin ==
    /\ Untested(tag = "live")  \* The tag picker lists only tags that are not archived.
    /\ Db(live = "no")  \* message_tag_link_message_id_tag_slug_live_idx allows one live link per message and tag.
    /\ live' = "yes"
    /\ UNCHANGED <<tag, gone>>
    /\ Commit

\* detachMessageTag: flag the live link deleted.
DetachAdmin ==
    /\ live = "yes"
    /\ Untested(tag = "live")  \* Badges and the picker show only tags that are not archived, so a link to an archived tag has no remove control.
    /\ live' = "no"
    /\ gone' = "yes"
    /\ UNCHANGED <<tag>>

Next ==
    \/ CreateTagAdmin \/ ArchiveTagAdmin \/ RestoreTagAdmin
    \/ AttachAdmin \/ DetachAdmin

----------------------------------------------------------------------------

=============================================================================
