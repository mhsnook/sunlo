----------------------------- MODULE friendship -----------------------------
(***************************************************************************)
(* The friendship state machine between two people, as the app runs it.   *)
(*                                                                         *)
(* The server keeps an append-only log of actions for the pair. The        *)
(* trigger validate_friend_request_action checks each new action against   *)
(* the newest one in the log, under a per-pair lock, and may rewrite it.   *)
(*                                                                         *)
(* Each person's client keeps its own copy of the log. The copy starts     *)
(* unloaded, then the first fetch fills it, then realtime adds rows one at *)
(* a time, in any order. The client reads its state from the newest row it *)
(* holds, and offers actions from that state (src/features/social/          *)
(* friendship.ts). A client can be behind the server, so the server can    *)
(* still refuse an action the client offered.                              *)
(*                                                                         *)
(* Run it with `pnpm check:tla`. TLC checks every order of these steps, up  *)
(* to MaxLog actions in the log.                                           *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS
    Users,      \* the two people in the pair
    MaxLog,     \* how many actions the log can hold, to keep the model finite
    UseLock     \* TRUE as in production; FALSE to see why the lock is there

ASSUME Cardinality(Users) = 2

Actions == {"invite", "accept", "decline", "cancel", "remove"}

\* One person's view of the pair. "unknown" exists only on a client whose
\* copy of the log has not loaded: it cannot tell "no history" from "not here
\* yet", so it offers no actions.
States == {"unknown", "unconnected", "pendingByMe", "pendingByThem", "friends"}

VARIABLES
    log,        \* the server log: a sequence of [by |-> user, type |-> action]
    loaded,     \* loaded[u]: u's client has fetched the log once
    seen,       \* seen[u]: the log positions u's client holds
    client,     \* client[u]: the request u's client has in flight, if any
    tx,         \* tx[u]: the server transaction handling u's request
    lock,       \* the user whose transaction holds the pair lock, or "none"
    refusals    \* every refusal so far, with what the client believed

vars == <<log, loaded, seen, client, tx, lock, refusals>>

Max(S) == CHOOSE i \in S : \A j \in S : j <= i

\* What u sees, given the log positions in S. The newest row decides.
StateOf(u, S) ==
    IF S = {} THEN "unconnected"
    ELSE LET newest == log[Max(S)] IN
        CASE newest.type = "accept" -> "friends"
          [] newest.type = "invite" ->
                IF newest.by = u THEN "pendingByMe" ELSE "pendingByThem"
          [] OTHER -> "unconnected"

ServerState(u) == StateOf(u, 1..Len(log))

ClientState(u) == IF loaded[u] THEN StateOf(u, seen[u]) ELSE "unknown"

(***************************************************************************)
(* The trigger: what it stores for action a when the actor sees state st,  *)
(* or "refuse". An invite to someone who already invited you is stored as  *)
(* an accept.                                                              *)
(***************************************************************************)
Trigger(st, a) ==
    CASE a = "invite"  -> CASE st = "unconnected"   -> "invite"
                            [] st = "pendingByThem" -> "accept"
                            [] OTHER                -> "refuse"
      [] a = "accept"  -> IF st = "pendingByThem" THEN "accept"  ELSE "refuse"
      [] a = "decline" -> IF st = "pendingByThem" THEN "decline" ELSE "refuse"
      [] a = "cancel"  -> IF st = "pendingByMe"   THEN "cancel"  ELSE "refuse"
      [] a = "remove"  -> IF st = "friends"       THEN "remove"  ELSE "refuse"

(***************************************************************************)
(* The client: the actions it lets a person send from state st. This is    *)
(* written separately from Trigger on purpose, the way friendship.ts is    *)
(* separate from the SQL. MirrorAgrees checks that the two agree.          *)
(***************************************************************************)
ClientAllowed(st) ==
    CASE st = "unknown"       -> {}
      [] st = "unconnected"   -> {"invite"}
      [] st = "pendingByMe"   -> {"cancel"}
      [] st = "pendingByThem" -> {"accept", "decline", "invite"}
      [] st = "friends"       -> {"remove"}

\* The client offers an action exactly when the trigger would accept it from
\* the same state. TLC checks this for every state before it starts.
ASSUME MirrorAgrees ==
    \A st \in States \ {"unknown"}, a \in Actions :
        (a \in ClientAllowed(st)) <=> (Trigger(st, a) /= "refuse")

Init ==
    /\ log = <<>>
    /\ loaded = [u \in Users |-> FALSE]
    /\ seen = [u \in Users |-> {}]
    /\ client = [u \in Users |-> [phase |-> "idle"]]
    /\ tx = [u \in Users |-> [pc |-> "idle"]]
    /\ lock = "none"
    /\ refusals = {}

\* The first fetch: the client receives every row committed so far.
Load(u) ==
    /\ ~loaded[u]
    /\ loaded' = [loaded EXCEPT ![u] = TRUE]
    /\ seen' = [seen EXCEPT ![u] = 1..Len(log)]
    /\ UNCHANGED <<log, client, tx, lock, refusals>>

\* Realtime delivers one committed row, in any order.
Deliver(u, i) ==
    /\ loaded[u]
    /\ i \notin seen[u]
    /\ seen' = [seen EXCEPT ![u] = @ \cup {i}]
    /\ UNCHANGED <<log, loaded, client, tx, lock, refusals>>

\* The person taps a button. The hook sends one request at a time.
Send(u, a) ==
    /\ client[u].phase = "idle"
    /\ Len(log) < MaxLog
    /\ a \in ClientAllowed(ClientState(u))
    /\ client' = [client EXCEPT ![u] =
            [phase |-> "sent", action |-> a, believed |-> ClientState(u)]]
    /\ UNCHANGED <<log, loaded, seen, tx, lock, refusals>>

\* The trigger takes the pair lock, then reads the newest action.
Begin(u) ==
    /\ client[u].phase = "sent"
    /\ tx[u].pc = "idle"
    /\ UseLock => lock = "none"
    /\ lock' = IF UseLock THEN u ELSE lock
    /\ tx' = [tx EXCEPT ![u] = [pc |-> "read", st |-> ServerState(u)]]
    /\ UNCHANGED <<log, loaded, seen, client, refusals>>

\* The trigger stores the action or raises, the transaction ends, and the
\* lock goes with it. On success, onInsert writes the stored row into the
\* actor's own copy.
Finish(u) ==
    /\ tx[u].pc = "read"
    /\ LET stored == Trigger(tx[u].st, client[u].action) IN
        IF stored = "refuse"
        THEN /\ refusals' = refusals \cup
                    {[believed |-> client[u].believed, actual |-> tx[u].st]}
             /\ UNCHANGED <<log, seen>>
        ELSE /\ log' = Append(log, [by |-> u, type |-> stored])
             /\ seen' = [seen EXCEPT ![u] = @ \cup {Len(log) + 1}]
             /\ UNCHANGED refusals
    /\ tx' = [tx EXCEPT ![u] = [pc |-> "idle"]]
    /\ client' = [client EXCEPT ![u] = [phase |-> "idle"]]
    /\ lock' = IF UseLock THEN "none" ELSE lock
    /\ UNCHANGED loaded

Next ==
    \E u \in Users :
        \/ Load(u)
        \/ \E i \in 1..Len(log) : Deliver(u, i)
        \/ \E a \in Actions : Send(u, a)
        \/ Begin(u)
        \/ Finish(u)

Fairness ==
    \A u \in Users :
        /\ WF_vars(Load(u))
        /\ WF_vars(\E i \in 1..Len(log) : Deliver(u, i))
        /\ WF_vars(Begin(u))
        /\ WF_vars(Finish(u))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties TLC checks. *)

TypeOK ==
    /\ \A i \in 1..Len(log) : log[i].by \in Users /\ log[i].type \in Actions
    /\ \A u \in Users : seen[u] \subseteq 1..Len(log)
    /\ lock \in Users \cup {"none"}


\* Every row in the log is one the trigger accepts after the rows before it.
\* Two concurrent invites break this without the lock: both read
\* "unconnected" and both store "invite", where the second must be an accept.
LogIsValid ==
    \A i \in 1..Len(log) :
        Trigger(StateOf(log[i].by, 1..(i - 1)), log[i].type) = log[i].type

\* A refusal only happens when the client's copy was behind the server.
\* If the client and the trigger disagreed on a rule, TLC would find a
\* refusal where the client was up to date.
RefusalsComeFromLag ==
    \A r \in refusals : r.believed /= r.actual

\* A client never acts before its copy of the log has loaded.
NoActionFromUnknown ==
    \A u \in Users : client[u].phase = "sent" => client[u].believed /= "unknown"

\* Once the actions stop, every client catches up with the server.
Converges ==
    <>[](\A u \in Users : loaded[u] /\ seen[u] = 1..Len(log))

-----------------------------------------------------------------------------
(* Per-person answers (friendship_answers.tla) read today's log the same   *)
(* way, so a move to that design needs no data migration.                  *)

IsYes(t) == t \in {"invite", "accept"}

\* Person p's answer after the first n rows: the value of p's newest row,
\* its position, and the position of p's newest "no".
AnswerOf(p, n) ==
    LET mine == {i \in 1..n : log[i].by = p}
        nos == {i \in mine : ~IsYes(log[i].type)}
    IN [value |-> IF mine = {} THEN "none"
                  ELSE IF IsYes(log[Max(mine)].type) THEN "yes" ELSE "no",
        at |-> IF mine = {} THEN 0 ELSE Max(mine),
        lastNoAt |-> IF nos = {} THEN 0 ELSE Max(nos)]

Asking(v, w) == v.value = "yes" /\ v.at > w.lastNoAt

AnswerStatus(u, n) ==
    LET mine == AnswerOf(u, n)
        theirs == AnswerOf(CHOOSE v \in Users : v /= u, n)
    IN IF Asking(mine, theirs) /\ Asking(theirs, mine) THEN "friends"
       ELSE IF Asking(mine, theirs) THEN "pendingByMe"
       ELSE IF Asking(theirs, mine) THEN "pendingByThem"
       ELSE "unconnected"

\* Every prefix of every log the trigger allows reads the same both ways.
SameAsAnswers ==
    \A u \in Users, n \in 0..Len(log) :
        StateOf(u, 1..n) = AnswerStatus(u, n)
=============================================================================
