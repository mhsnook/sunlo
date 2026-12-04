-------------------------- MODULE friendship_answers --------------------------
(***************************************************************************)
(* A DRAFT of a different friendship design, for comparison with          *)
(* friendship.tla. Nothing in the app implements it.                       *)
(*                                                                         *)
(* Each person owns one answer about the pair, "yes" or "no", and only     *)
(* that person writes it. "Yes" is invite or accept; "no" is cancel,       *)
(* decline or remove. The status is read from the two answers. The server  *)
(* stamps each answer with a time, and never refuses one, so there is no   *)
(* trigger to check transitions and no lock.                               *)
(*                                                                         *)
(* A "yes" only counts while it is newer than the other person's last     *)
(* "no", so each answer also carries the time of its writer's last "no".   *)
(* With Naive = TRUE the status ignores those times, and TLC finds a       *)
(* friendship that one side never agreed to.                               *)
(*                                                                         *)
(* Each client keeps the newest version of each answer it has received.   *)
(* Realtime delivers versions in any order, and the two answers can lag    *)
(* by different amounts.                                                   *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS
    Users,      \* the two people in the pair
    MaxWrites,  \* how many answers can be written, to keep the model finite
    Naive       \* TRUE: a "yes" counts whenever it is the latest answer

ASSUME Cardinality(Users) = 2

Other(u) == CHOOSE v \in Users : v /= u

VARIABLES
    clock,      \* the server time of the newest answer
    hist,       \* hist[p]: every version of p's answer, oldest first
    writes,     \* every answer in server order: [by, value]
    loaded,     \* loaded[c]: c's client has fetched both answers once
    top,        \* top[c][p]: the newest version of p's answer c holds
    moments     \* every pair of versions that was current at the same time

vars == <<clock, hist, writes, loaded, top, moments>>

\* Version 0 is the answer before anyone said anything.
Ver(p, i) ==
    IF i = 0 THEN [value |-> "none", at |-> 0, lastNoAt |-> 0]
    ELSE hist[p][i]

\* v's "yes" still stands against the other person's answer w.
Asking(v, w) == v.value = "yes" /\ (Naive \/ v.at > w.lastNoAt)

\* The status as one person sees it, from their answer and the other's.
StatusOf(mine, theirs) ==
    IF Asking(mine, theirs) /\ Asking(theirs, mine) THEN "friends"
    ELSE IF Asking(mine, theirs) THEN "pendingByMe"
    ELSE IF Asking(theirs, mine) THEN "pendingByThem"
    ELSE "unconnected"

Current == [p \in Users |-> Len(hist[p])]

ServerStatus(u) == StatusOf(Ver(u, Current[u]), Ver(Other(u), Current[Other(u)]))

Shown(c) ==
    IF ~loaded[c] THEN "unknown"
    ELSE StatusOf(Ver(c, top[c][c]), Ver(Other(c), top[c][Other(c)]))

\* The answers the client offers from each status. The labels stay the same
\* as today: invite and accept send "yes"; cancel, decline and remove "no".
Offers(st) ==
    CASE st = "unknown"       -> {}
      [] st = "unconnected"   -> {"yes"}
      [] st = "pendingByMe"   -> {"no"}
      [] st = "pendingByThem" -> {"yes", "no"}
      [] st = "friends"       -> {"no"}

Init ==
    /\ clock = 0
    /\ hist = [p \in Users |-> <<>>]
    /\ writes = <<>>
    /\ loaded = [c \in Users |-> FALSE]
    /\ top = [c \in Users |-> [p \in Users |-> 0]]
    /\ moments = {[p \in Users |-> 0]}

Load(c) ==
    /\ ~loaded[c]
    /\ loaded' = [loaded EXCEPT ![c] = TRUE]
    /\ top' = [top EXCEPT ![c] = Current]
    /\ UNCHANGED <<clock, hist, writes, moments>>

\* Realtime delivers a newer version of p's answer, possibly skipping some.
Deliver(c, p, i) ==
    /\ loaded[c]
    /\ i > top[c][p]
    /\ top' = [top EXCEPT ![c][p] = i]
    /\ UNCHANGED <<clock, hist, writes, loaded, moments>>

\* The person taps a button. The server stamps the answer and stores it. It
\* never refuses, so the client can write optimistically with no rollback.
Say(u, v) ==
    /\ Len(writes) < MaxWrites
    /\ v \in Offers(Shown(u))
    /\ LET prev == Ver(u, Current[u])
           next == [value |-> v, at |-> clock + 1,
                    lastNoAt |-> IF v = "no" THEN clock + 1 ELSE prev.lastNoAt]
       IN /\ clock' = clock + 1
          /\ hist' = [hist EXCEPT ![u] = Append(@, next)]
          /\ writes' = Append(writes, [by |-> u, value |-> v])
          /\ top' = [top EXCEPT ![u][u] = Current[u] + 1]
          /\ moments' = moments \cup {[Current EXCEPT ![u] = @ + 1]}
    /\ UNCHANGED loaded

Next ==
    \E c \in Users :
        \/ Load(c)
        \/ \E p \in Users : \E i \in 1..Len(hist[p]) : Deliver(c, p, i)
        \/ \E v \in {"yes", "no"} : Say(c, v)

Fairness ==
    \A c \in Users :
        /\ WF_vars(Load(c))
        /\ WF_vars(\E p \in Users : \E i \in 1..Len(hist[p]) : Deliver(c, p, i))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties TLC checks. *)

TypeOK ==
    /\ clock = Len(writes)
    /\ \A c, p \in Users : top[c][p] \in 0..Len(hist[p])

\* The two people always see the same status, each from their own side.
Mirrored ==
    LET a == CHOOSE u \in Users : TRUE
        flip(st) == CASE st = "pendingByMe"   -> "pendingByThem"
                      [] st = "pendingByThem" -> "pendingByMe"
                      [] OTHER                -> st
    IN ServerStatus(Other(a)) = flip(ServerStatus(a))

LastNo == LET nos == {i \in 1..Len(writes) : writes[i].value = "no"}
          IN IF nos = {} THEN 0 ELSE CHOOSE i \in nos : \A j \in nos : j <= i

\* Two people are friends only if both said "yes" after the last "no" from
\* either of them. Naive = TRUE breaks this: a "yes" from before a decline
\* still counts when the decliner later says "yes" themselves.
ConsentRespected ==
    \A u \in Users :
        ServerStatus(u) = "friends" =>
            \A p \in Users :
                \E i \in (LastNo + 1)..Len(writes) :
                    writes[i].by = p /\ writes[i].value = "yes"

\* Every pair of answer versions a client holds was current on the server at
\* the same moment. This does NOT hold, and is kept as a must-fail check:
\* the two answers lag independently, and an optimistic write pairs a new
\* answer with a stale copy of the other one. A client can briefly show a
\* status that the server never had. TLC's shortest example: both people
\* tap Invite at once, and each client shows its own request as sent while
\* the server already has them as friends. A longer one: B accepts from a
\* stale copy after A cancelled, and B's client shows "friends".
ViewsAreRealMoments ==
    \A c \in Users : loaded[c] => top[c] \in moments

\* Once the answers stop, every client catches up with the server.
Converges ==
    <>[](\A c \in Users : loaded[c] /\ top[c] = Current)

=============================================================================
