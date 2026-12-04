-------------------------- MODULE friendship_table --------------------------
(* Prints the buttons the friendship spec offers, one line per state and   *)
(* action. scripts/check-tla.sh turns the lines into friendship.table.json, *)
(* which friendship.test.ts checks src/features/social/friendship.ts       *)
(* against.                                                                *)
EXTENDS friendship

ASSUME \A st \in States, a \in Actions :
    a \in Offers(st) => PrintT(<<"offer", st, a, AnswerOf(a)>>)
=============================================================================
