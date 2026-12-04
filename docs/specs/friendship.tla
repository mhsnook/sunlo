----------------------------- MODULE friendship -----------------------------
(***************************************************************************)
(* The friendship between two people, as the app runs it.                 *)
(*                                                                         *)
(* Each person owns one answer about the pair: "yes" (invite or accept) or *)
(* "no" (cancel, decline or remove). The server keeps every answer in an   *)
(* append-only log, stamps each one with its time, and never refuses one.  *)
(*                                                                         *)
(* The rule: a "yes" counts while it is newer than every "no" in the pair. *)
(* Two people are friends when both have a "yes" that counts.              *)
(*                                                                         *)
(* What the model lets happen, because production lets it happen:         *)
(*  - The server stamps a write when its transaction starts, and the       *)
(*    transactions commit in any order.                                    *)
(*  - Realtime delivers rows to each client in any order.                  *)
(*  - A client shows its own answer at once, before the server stores it,  *)
(*    and offers its buttons from what it shows.                           *)
(*  - The Liar's client sends any answer, at any time, with any stamp up   *)
(*    to the server's clock. The trigger caps a stamp, but does not        *)
(*    refuse one from the past.                                            *)
(*                                                                         *)
(* Run it with `pnpm check:tla`. TLC checks every order of these steps, up *)
(* to MaxWrites answers.                                                   *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS
    Users,      \* the two people in the pair
    Liar,       \* the person whose client ignores the app's rules, or none
    MaxWrites,  \* how many answers can be written, to keep the model finite
    Queue,      \* TRUE as in production: a client sends its writes one at a time
    Naive       \* TRUE: a "yes" counts whenever it is its writer's newest answer

ASSUME Cardinality(Users) = 2

Other(u) == CHOOSE v \in Users : v /= u
Honest == Users \ {Liar}

Actions == {"invite", "accept", "decline", "cancel", "remove"}
AnswerOf(a) == IF a \in {"invite", "accept"} THEN "yes" ELSE "no"

\* One person's view of the pair. "unknown" exists only on a client that has
\* not fetched the log yet: it cannot tell "no history" from "not here yet".
States == {"unknown", "unconnected", "pendingByMe", "pendingByThem", "friends"}

\* The buttons the app shows in each state (src/features/social/friendship.ts).
Offers(st) ==
    CASE st = "unknown"       -> {}
      [] st = "unconnected"   -> {"invite"}
      [] st = "pendingByMe"   -> {"cancel"}
      [] st = "pendingByThem" -> {"accept", "decline"}
      [] st = "friends"       -> {"remove"}

VARIABLES
    clock,      \* the server's clock
    nextId,     \* the id the next answer gets; ids follow the order of clicks
    clicks,     \* clicks[u]: every answer u's client sent, oldest first
    queue,      \* queue[u]: ids of u's answers that the server has not started
    inflight,   \* stamped rows whose transactions have not committed
    log,        \* committed rows: [id, by, value, at]
    loaded,     \* loaded[u]: u's client has fetched the log once
    held,       \* held[u]: the committed rows u's client has received
    opt         \* opt[u]: u's own rows that the server has not acknowledged

vars == <<clock, nextId, clicks, queue, inflight, log, loaded, held, opt>>

-----------------------------------------------------------------------------
(* The rule. Stamps are numbers, and a tie is broken by id, as the view and *)
(* the client fold break it.                                               *)

Newer(r, s) == r.at > s.at \/ (r.at = s.at /\ r.id > s.id)

Newest(R) == CHOOSE r \in R : \A s \in R : s = r \/ Newer(r, s)

\* p's "yes" counts in the set of rows R.
Asking(p, R) ==
    LET mine == {r \in R : r.by = p}
    IN IF Naive
       THEN mine /= {} /\ Newest(mine).value = "yes"
       ELSE \E y \in mine :
                /\ y.value = "yes"
                /\ \A n \in R : n.value = "no" => Newer(y, n)

\* The status u reads from the rows R.
StatusOf(u, R) ==
    IF Asking(u, R) /\ Asking(Other(u), R) THEN "friends"
    ELSE IF Asking(u, R) THEN "pendingByMe"
    ELSE IF Asking(Other(u), R) THEN "pendingByThem"
    ELSE "unconnected"

\* What u's client shows: the rows it holds, with its own unacknowledged
\* answers on top.
Shown(u) ==
    IF ~loaded[u] THEN "unknown"
    ELSE StatusOf(u, {r \in held[u] : r.id \notin {o.id : o \in opt[u]}} \cup opt[u])

-----------------------------------------------------------------------------

Init ==
    /\ clock = 0
    /\ nextId = 1
    /\ clicks = [u \in Users |-> <<>>]
    /\ queue = [u \in Users |-> <<>>]
    /\ inflight = {}
    /\ log = {}
    /\ loaded = [u \in Users |-> FALSE]
    /\ held = [u \in Users |-> {}]
    /\ opt = [u \in Users |-> {}]

Load(u) ==
    /\ ~loaded[u]
    /\ loaded' = [loaded EXCEPT ![u] = TRUE]
    /\ held' = [held EXCEPT ![u] = log]
    /\ UNCHANGED <<clock, nextId, clicks, queue, inflight, log, opt>>

\* An honest person taps a button. Their client shows the answer at once,
\* stamped after every row it holds, and queues the write.
Click(u, a) ==
    /\ u \in Honest
    /\ nextId <= MaxWrites
    /\ a \in Offers(Shown(u))
    /\ LET stamps == {r.at : r \in held[u] \cup opt[u]}
           local == IF stamps = {} THEN 1
                    ELSE 1 + CHOOSE s \in stamps : \A t \in stamps : s >= t
       IN opt' = [opt EXCEPT ![u] = @ \cup
                    {[id |-> nextId, by |-> u, value |-> AnswerOf(a), at |-> local]}]
    /\ clicks' = [clicks EXCEPT ![u] = Append(@, AnswerOf(a))]
    /\ queue' = [queue EXCEPT ![u] = Append(@, nextId)]
    /\ nextId' = nextId + 1
    /\ UNCHANGED <<clock, inflight, log, loaded, held>>

\* u has a write the server started but u's client has not seen acknowledged.
Busy(u) == \E o \in opt[u] : o.id \notin {queue[u][i] : i \in 1..Len(queue[u])}

\* The server starts one of u's writes and stamps it with its clock. Honest
\* stamps are even; the Liar's odd stamps fall between them.
Begin(u, i) ==
    /\ i \in 1..Len(queue[u])
    /\ Queue => (i = 1 /\ ~Busy(u))
    /\ LET o == CHOOSE r \in opt[u] : r.id = queue[u][i]
       IN inflight' = inflight \cup {[o EXCEPT !.at = 2 * (clock + 1)]}
    /\ clock' = clock + 1
    /\ queue' = [queue EXCEPT ![u] = SubSeq(@, 1, i - 1) \o SubSeq(@, i + 1, Len(@))]
    /\ UNCHANGED <<nextId, clicks, log, loaded, held, opt>>

\* The Liar's client writes any answer straight to the server, with any stamp
\* up to the server's clock.
Lie(v, at) ==
    /\ Liar \in Users
    /\ nextId <= MaxWrites
    /\ inflight' = inflight \cup {[id |-> nextId, by |-> Liar, value |-> v, at |-> at]}
    /\ nextId' = nextId + 1
    /\ clock' = clock + 1
    /\ UNCHANGED <<clicks, queue, log, loaded, held, opt>>

Commit(r) ==
    /\ inflight' = inflight \ {r}
    /\ log' = log \cup {r}
    /\ UNCHANGED <<clock, nextId, clicks, queue, loaded, held, opt>>

\* Realtime brings u a row, its own or the other person's.
Deliver(u, r) ==
    /\ loaded[u]
    /\ r \notin held[u]
    /\ held' = [held EXCEPT ![u] = @ \cup {r}]
    /\ UNCHANGED <<clock, nextId, clicks, queue, inflight, log, loaded, opt>>

\* The insert returns. The handler writes the stored row into the synced
\* layer, and the optimistic row drops.
Ack(u, r) ==
    /\ r.by = u
    /\ r.id \in {o.id : o \in opt[u]}
    /\ opt' = [opt EXCEPT ![u] = {o \in @ : o.id /= r.id}]
    /\ held' = [held EXCEPT ![u] = @ \cup {r}]
    /\ UNCHANGED <<clock, nextId, clicks, queue, inflight, log, loaded>>

Next ==
    \/ \E u \in Users :
        \/ Load(u)
        \/ \E a \in Actions : Click(u, a)
        \/ \E i \in 1..Len(queue[u]) : Begin(u, i)
        \/ \E r \in log : Deliver(u, r) \/ Ack(u, r)
    \/ \E v \in {"yes", "no"}, at \in 0..(2 * (clock + 1)) : Lie(v, at)
    \/ \E r \in inflight : Commit(r)

Fairness ==
    /\ \A u \in Users :
        /\ WF_vars(Load(u))
        /\ WF_vars(\E i \in 1..Len(queue[u]) : Begin(u, i))
        /\ WF_vars(\E r \in log : Deliver(u, r))
        /\ WF_vars(\E r \in log : Ack(u, r))
    /\ WF_vars(\E r \in inflight : Commit(r))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties TLC checks. *)

TypeOK ==
    /\ nextId \in 1..(MaxWrites + 1)
    /\ \A r \in inflight \cup log : r.value \in {"yes", "no"} /\ r.by \in Users
    /\ \A u \in Users : held[u] \subseteq log

\* Both people read the same status, each from their own side.
Mirrored ==
    LET a == CHOOSE u \in Users : TRUE
        flip(st) == CASE st = "pendingByMe"   -> "pendingByThem"
                      [] st = "pendingByThem" -> "pendingByMe"
                      [] OTHER                -> st
    IN StatusOf(Other(a), log) = flip(StatusOf(a, log))

\* Once an honest person's last answer is "no" and the server has stored it,
\* their "yes" does not count, whatever the other person sent and stamped.
\* It fails with Queue = FALSE: the server can start an invite after the
\* cancel that followed it, and the invite stands.
NoStands ==
    \A p \in Honest :
        (opt[p] = {} /\ clicks[p] /= <<>> /\ clicks[p][Len(clicks[p])] = "no")
            => ~Asking(p, log)

\* Friends means both said "yes" after the newest "no" from either of them.
\* It fails with Naive = TRUE: a invites, b declines, then b invites, and the
\* two are friends although a never answered b's invite.
ConsentRespected ==
    StatusOf(CHOOSE u \in Users : TRUE, log) = "friends" =>
        \A p \in Users :
            \E y \in log :
                /\ y.by = p
                /\ y.value = "yes"
                /\ \A n \in log : n.value = "no" => Newer(y, n)

\* What a client shows is a status the server's log has at this moment. It
\* does NOT hold, and is kept as a must-fail check: a client shows its own
\* answer before the server stores it, and the other person's rows arrive
\* late. The shortest example: both people tap Invite at once, and each
\* client shows its own request as sent while the log already reads friends.
ShowsTheLog ==
    \A u \in Honest : loaded[u] => Shown(u) = StatusOf(u, log)

\* Once the writes stop, every honest client shows what the log says.
Converges ==
    <>[](\A u \in Honest : Shown(u) = StatusOf(u, log))

=============================================================================
