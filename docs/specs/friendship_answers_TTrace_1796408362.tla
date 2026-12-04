---- MODULE friendship_answers_TTrace_1796408362 ----
EXTENDS Sequences, TLCExt, friendship_answers_TEConstants, Toolbox, friendship_answers, Naturals, TLC

_expression ==
    LET friendship_answers_TEExpression == INSTANCE friendship_answers_TEExpression
    IN friendship_answers_TEExpression!expression
----

_trace ==
    LET friendship_answers_TETrace == INSTANCE friendship_answers_TETrace
    IN friendship_answers_TETrace!trace
----

_inv ==
    ~(
        TLCGet("level") = Len(_TETrace)
        /\
        loaded = ((a :> TRUE @@ b :> TRUE))
        /\
        hist = ((a :> <<[value |-> "yes", at |-> 1, lastNoAt |-> 0], [value |-> "no", at |-> 3, lastNoAt |-> 3], [value |-> "yes", at |-> 4, lastNoAt |-> 3]>> @@ b :> <<[value |-> "yes", at |-> 2, lastNoAt |-> 0]>>))
        /\
        moments = ({(a :> 0 @@ b :> 0), (a :> 1 @@ b :> 0), (a :> 1 @@ b :> 1), (a :> 2 @@ b :> 1), (a :> 3 @@ b :> 1)})
        /\
        top = ((a :> (a :> 3 @@ b :> 0) @@ b :> (a :> 1 @@ b :> 1)))
        /\
        clock = (4)
        /\
        writes = (<<[value |-> "yes", by |-> a], [value |-> "yes", by |-> b], [value |-> "no", by |-> a], [value |-> "yes", by |-> a]>>)
    )
----

_init ==
    /\ top = _TETrace[1].top
    /\ loaded = _TETrace[1].loaded
    /\ writes = _TETrace[1].writes
    /\ hist = _TETrace[1].hist
    /\ moments = _TETrace[1].moments
    /\ clock = _TETrace[1].clock
----

_next ==
    /\ \E i,j \in DOMAIN _TETrace:
        /\ \/ /\ j = i + 1
              /\ i = TLCGet("level")
        /\ top  = _TETrace[i].top
        /\ top' = _TETrace[j].top
        /\ loaded  = _TETrace[i].loaded
        /\ loaded' = _TETrace[j].loaded
        /\ writes  = _TETrace[i].writes
        /\ writes' = _TETrace[j].writes
        /\ hist  = _TETrace[i].hist
        /\ hist' = _TETrace[j].hist
        /\ moments  = _TETrace[i].moments
        /\ moments' = _TETrace[j].moments
        /\ clock  = _TETrace[i].clock
        /\ clock' = _TETrace[j].clock

\* Uncomment the ASSUME below to write the states of the error trace
\* to the given file in Json format. Note that you can pass any tuple
\* to `JsonSerialize`. For example, a sub-sequence of _TETrace.
    \* ASSUME
    \*     LET J == INSTANCE Json
    \*         IN J!JsonSerialize("friendship_answers_TTrace_1796408362.json", _TETrace)

=============================================================================

 Note that you can extract this module `friendship_answers_TEExpression`
  to a dedicated file to reuse `expression` (the module in the 
  dedicated `friendship_answers_TEExpression.tla` file takes precedence 
  over the module `friendship_answers_TEExpression` below).

---- MODULE friendship_answers_TEExpression ----
EXTENDS Sequences, TLCExt, friendship_answers_TEConstants, Toolbox, friendship_answers, Naturals, TLC

expression == 
    [
        \* To hide variables of the `friendship_answers` spec from the error trace,
        \* remove the variables below.  The trace will be written in the order
        \* of the fields of this record.
        top |-> top
        ,loaded |-> loaded
        ,writes |-> writes
        ,hist |-> hist
        ,moments |-> moments
        ,clock |-> clock
        
        \* Put additional constant-, state-, and action-level expressions here:
        \* ,_stateNumber |-> _TEPosition
        \* ,_topUnchanged |-> top = top'
        
        \* Format the `top` variable as Json value.
        \* ,_topJson |->
        \*     LET J == INSTANCE Json
        \*     IN J!ToJson(top)
        
        \* Lastly, you may build expressions over arbitrary sets of states by
        \* leveraging the _TETrace operator.  For example, this is how to
        \* count the number of times a spec variable changed up to the current
        \* state in the trace.
        \* ,_topModCount |->
        \*     LET F[s \in DOMAIN _TETrace] ==
        \*         IF s = 1 THEN 0
        \*         ELSE IF _TETrace[s].top # _TETrace[s-1].top
        \*             THEN 1 + F[s-1] ELSE F[s-1]
        \*     IN F[_TEPosition - 1]
    ]

=============================================================================



Parsing and semantic processing can take forever if the trace below is long.
 In this case, it is advised to uncomment the module below to deserialize the
 trace from a generated binary file.

\*
\*---- MODULE friendship_answers_TETrace ----
\*EXTENDS IOUtils, friendship_answers_TEConstants, friendship_answers, TLC
\*
\*trace == IODeserialize("friendship_answers_TTrace_1796408362.bin", TRUE)
\*
\*=============================================================================
\*

---- MODULE friendship_answers_TETrace ----
EXTENDS friendship_answers_TEConstants, friendship_answers, TLC

trace == 
    <<
    ([loaded |-> (a :> FALSE @@ b :> FALSE),hist |-> (a :> <<>> @@ b :> <<>>),moments |-> {(a :> 0 @@ b :> 0)},top |-> (a :> (a :> 0 @@ b :> 0) @@ b :> (a :> 0 @@ b :> 0)),clock |-> 0,writes |-> <<>>]),
    ([loaded |-> (a :> TRUE @@ b :> FALSE),hist |-> (a :> <<>> @@ b :> <<>>),moments |-> {(a :> 0 @@ b :> 0)},top |-> (a :> (a :> 0 @@ b :> 0) @@ b :> (a :> 0 @@ b :> 0)),clock |-> 0,writes |-> <<>>]),
    ([loaded |-> (a :> TRUE @@ b :> FALSE),hist |-> (a :> <<[value |-> "yes", at |-> 1, lastNoAt |-> 0]>> @@ b :> <<>>),moments |-> {(a :> 0 @@ b :> 0), (a :> 1 @@ b :> 0)},top |-> (a :> (a :> 1 @@ b :> 0) @@ b :> (a :> 0 @@ b :> 0)),clock |-> 1,writes |-> <<[value |-> "yes", by |-> a]>>]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),hist |-> (a :> <<[value |-> "yes", at |-> 1, lastNoAt |-> 0]>> @@ b :> <<>>),moments |-> {(a :> 0 @@ b :> 0), (a :> 1 @@ b :> 0)},top |-> (a :> (a :> 1 @@ b :> 0) @@ b :> (a :> 1 @@ b :> 0)),clock |-> 1,writes |-> <<[value |-> "yes", by |-> a]>>]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),hist |-> (a :> <<[value |-> "yes", at |-> 1, lastNoAt |-> 0]>> @@ b :> <<[value |-> "yes", at |-> 2, lastNoAt |-> 0]>>),moments |-> {(a :> 0 @@ b :> 0), (a :> 1 @@ b :> 0), (a :> 1 @@ b :> 1)},top |-> (a :> (a :> 1 @@ b :> 0) @@ b :> (a :> 1 @@ b :> 1)),clock |-> 2,writes |-> <<[value |-> "yes", by |-> a], [value |-> "yes", by |-> b]>>]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),hist |-> (a :> <<[value |-> "yes", at |-> 1, lastNoAt |-> 0], [value |-> "no", at |-> 3, lastNoAt |-> 3]>> @@ b :> <<[value |-> "yes", at |-> 2, lastNoAt |-> 0]>>),moments |-> {(a :> 0 @@ b :> 0), (a :> 1 @@ b :> 0), (a :> 1 @@ b :> 1), (a :> 2 @@ b :> 1)},top |-> (a :> (a :> 2 @@ b :> 0) @@ b :> (a :> 1 @@ b :> 1)),clock |-> 3,writes |-> <<[value |-> "yes", by |-> a], [value |-> "yes", by |-> b], [value |-> "no", by |-> a]>>]),
    ([loaded |-> (a :> TRUE @@ b :> TRUE),hist |-> (a :> <<[value |-> "yes", at |-> 1, lastNoAt |-> 0], [value |-> "no", at |-> 3, lastNoAt |-> 3], [value |-> "yes", at |-> 4, lastNoAt |-> 3]>> @@ b :> <<[value |-> "yes", at |-> 2, lastNoAt |-> 0]>>),moments |-> {(a :> 0 @@ b :> 0), (a :> 1 @@ b :> 0), (a :> 1 @@ b :> 1), (a :> 2 @@ b :> 1), (a :> 3 @@ b :> 1)},top |-> (a :> (a :> 3 @@ b :> 0) @@ b :> (a :> 1 @@ b :> 1)),clock |-> 4,writes |-> <<[value |-> "yes", by |-> a], [value |-> "yes", by |-> b], [value |-> "no", by |-> a], [value |-> "yes", by |-> a]>>])
    >>
----


=============================================================================

---- MODULE friendship_answers_TEConstants ----
EXTENDS friendship_answers

CONSTANTS a, b

=============================================================================

---- CONFIG friendship_answers_TTrace_1796408362 ----
CONSTANTS
    Users = { a , b }
    MaxWrites = 4
    Naive = TRUE
    a = a
    b = b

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
\* Generated on Fri Dec 04 18:19:23 UTC 2026