-------------------------- MODULE friendship_table --------------------------
(* Prints the rules of the friendship spec, one line per state and action.  *)
(* scripts/check-tla.sh turns the lines into friendship.table.json, which   *)
(* friendship.test.ts checks src/features/social/friendship.ts against.     *)
EXTENDS friendship

ASSUME \A st \in States, a \in Actions :
    PrintT(<<"rule", st, a, Trigger(st, a), a \in ClientAllowed(st)>>)
=============================================================================
