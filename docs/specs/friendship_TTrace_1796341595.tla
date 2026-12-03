---- MODULE friendship_TTrace_1796341595 ----
EXTENDS Sequences, TLCExt, friendship, Toolbox, Naturals, TLC, friendship_TEConstants

_expression ==
    LET friendship_TEExpression == INSTANCE friendship_TEExpression
    IN friendship_TEExpression!expression
----

_trace ==
    LET friendship_TETrace == INSTANCE friendship_TETrace
    IN friendship_TETrace!trace
----

_inv ==
    ~(
        TLCGet("level") = Len(_TETrace)
        /\
        loaded = ((a :> TRUE @@ b :> TRUE))
        /\
        tx = ((a :> [pc |-> "idle"] @@ b :> [pc |-> "idle"]))
        /\
        log = (<<[type |-> "invite", by |-> a], [type |-> "invite", by |-> b]>>)
        /\
        refusals = ({})
        /\
        lock = ("none")
        /\
        client = ((a :> [phase |-> "idle"] @@ b :> [phase |-> "idle"]))
        /\
        seen = ((a :> {1} @@ b :> {2}))
    )
----

_init ==
    /\ refusals = _TETrace[1].refusals
    /\ seen = _TETrace[1].seen
    /\ lock = _TETrace[1].lock
    /\ tx = _TETrace[1].tx
    /\ loaded = _TETrace[1].loaded
    /\ client = _TETrace[1].client
    /\ log = _TETrace[1].log
----

_next ==
    /\ \E i,j \in DOMAIN _TETrace:
        /\ \/ /\ j = i + 1
              /\ i = TLCGet("level")
        /\ refusals  = _TETrace[i].refusals
        /\ refusals' = _TETrace[j].refusals
        /\ seen  = _TETrace[i].seen
        /\ seen' = _TETrace[j].seen
        /\ lock  = _TETrace[i].lock
        /\ lock' = _TETrace[j].lock
        /\ tx  = _TETrace[i].tx
        /\ tx' = _TETrace[j].tx
        /\ loaded  = _TETrace[i].loaded
        /\ loaded' = _TETrace[j].loaded
        /\ client  = _TETrace[i].client
        /\ client' = _TETrace[j].client
        /\ log  = _TETrace[i].log
        /\ log' = _TETrace[j].log

\* Uncomment the ASSUME below to write the states of the error trace
\* to the given file in Json format. Note that you can pass any tuple
\* to `JsonSerialize`. For example, a sub-sequence of _TETrace.
    \* ASSUME
    \*     LET J == INSTANCE Json
    \*         IN J!JsonSerialize("friendship_TTrace_1796341595.json", _TETrace)

=============================================================================

 Note that you can extract this module `friendship_TEExpression`
  to a dedicated file to reuse `expression` (the module in the 
  dedicated `friendship_TEExpression.tla` file takes precedence 
  over the module `friendship_TEExpression` below).

---- MODULE friendship_TEExpression ----
EXTENDS Sequences, TLCExt, friendship, Toolbox, Naturals, TLC, friendship_TEConstants

expression == 
    [
        \* To hide variables of the `friendship` spec from the error trace,
        \* remove the variables below.  The trace will be written in the order
        \* of the fields of this record.
        refusals |-> refusals
        ,seen |-> seen
        ,lock |-> lock
        ,tx |-> tx
        ,loaded |-> loaded
        ,client |-> client
        ,log |-> log
        
        \* Put additional constant-, state-, and action-level expressions here:
        \* ,_stateNumber |-> _TEPosition
        \* ,_refusalsUnchanged |-> refusals = refusals'
        
        \* Format the `refusals` variable as Json value.
        \* ,_refusalsJson |->
        \*     LET J == INSTANCE Json
        \*     IN J!ToJson(refusals)
        
        \* Lastly, you may build expressions over arbitrary sets of states by
        \* leveraging the _TETrace operator.  For example, this is how to
        \* count the number of times a spec variable changed up to the current
        \* state in the trace.
        \* ,_refusalsModCount |->
        \*     LET F[s \in DOMAIN _TETrace] ==
        \*         IF s = 1 THEN 0
        \*         ELSE IF _TETrace[s].refusals # _TETrace[s-1].refusals
        \*             THEN 1 + F[s-1] ELSE F[s-1]
        \*     IN F[_TEPosition - 1]
    ]

=============================================================================



Parsing and semantic processing can take forever if the trace below is long.
 In this case, it is advised to uncomment the module below to deserialize the
 trace from a generated binary file.

\*
\*---- MODULE friendship_TETrace ----
\*EXTENDS IOUtils, friendship, TLC, friendship_TEConstants
\*
\*trace == IODeserialize("friendship_TTrace_1796341595.bin", TRUE)
\*
\*=============================================================================
\*

---- MODULE friendship_TETrace ----
EXTENDS friendship, TLC, friendship_TEConstants

trace == 
    <<
    ([loaded |-> (a :> FALSE @@ b :> FALSE),tx |-> (a :> [pc |-> "idle"] @@ b :> [pc |-> "idle"]),log |-> <<>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "idle"] @@ b :> [phase |-> "idle"]),seen |-> (a :> {} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> FALSE),tx |-> (a :> [pc |-> "idle"] @@ b :> [pc |-> "idle"]),log |-> <<>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "idle"] @@ b :> [phase |-> "idle"]),seen |-> (a :> {} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> FALSE),tx |-> (a :> [pc |-> "idle"] @@ b :> [pc |-> "idle"]),log |-> <<>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"] @@ b :> [phase |-> "idle"]),seen |-> (a :> {} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),tx |-> (a :> [pc |-> "idle"] @@ b :> [pc |-> "idle"]),log |-> <<>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"] @@ b :> [phase |-> "idle"]),seen |-> (a :> {} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),tx |-> (a :> [pc |-> "idle"] @@ b :> [pc |-> "idle"]),log |-> <<>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"] @@ b :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"]),seen |-> (a :> {} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),tx |-> (a :> [st |-> "unconnected", pc |-> "read"] @@ b :> [pc |-> "idle"]),log |-> <<>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"] @@ b :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"]),seen |-> (a :> {} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),tx |-> (a :> [st |-> "unconnected", pc |-> "read"] @@ b :> [st |-> "unconnected", pc |-> "read"]),log |-> <<>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"] @@ b :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"]),seen |-> (a :> {} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),tx |-> (a :> [pc |-> "idle"] @@ b :> [st |-> "unconnected", pc |-> "read"]),log |-> <<[type |-> "invite", by |-> a]>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "idle"] @@ b :> [phase |-> "sent", action |-> "invite", believed |-> "unconnected"]),seen |-> (a :> {1} @@ b :> {})]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),tx |-> (a :> [pc |-> "idle"] @@ b :> [pc |-> "idle"]),log |-> <<[type |-> "invite", by |-> a], [type |-> "invite", by |-> b]>>,refusals |-> {},lock |-> "none",client |-> (a :> [phase |-> "idle"] @@ b :> [phase |-> "idle"]),seen |-> (a :> {1} @@ b :> {2})])
    >>
----


=============================================================================

---- MODULE friendship_TEConstants ----
EXTENDS friendship

CONSTANTS a, b

=============================================================================

---- CONFIG friendship_TTrace_1796341595 ----
CONSTANTS
    Users = { a , b }
    MaxLog = 4
    UseLock = FALSE
    b = b
    a = a

INVARIANT
    _inv

CHECK_DEADLOCK
    \* CHECK_DEADLOCK off because of PROPERTY or INVARIANT above.
    FALSE

INIT
    _init

NEXT
    _next

CONSTANT
    _TETrace <- _trace

ALIAS
    _expression
=============================================================================
\* Generated on Thu Dec 03 23:46:36 UTC 2026