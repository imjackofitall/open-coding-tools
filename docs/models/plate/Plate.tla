---- MODULE Plate ----
\* One slice of an order, from the executive chef's brief to the chef's go.
\* The rules a chef cares about are the invariants at the bottom.

VARIABLES phase, cook, passed, chefGo
vars == <<phase, cook, passed, chefGo>>

Phases == {"ordered", "cooking", "tasting", "integrated", "served"}

TypeOK ==
    /\ phase \in Phases
    /\ cook \in {"none", "working", "stuck", "done"}
    /\ passed \in BOOLEAN
    /\ chefGo \in BOOLEAN

Init ==
    /\ phase = "ordered"
    /\ cook = "none"
    /\ passed = FALSE
    /\ chefGo = FALSE

\* The executive chef briefs a cook at its own station.
Brief ==
    /\ phase = "ordered"
    /\ phase' = "cooking" /\ cook' = "working"
    /\ UNCHANGED <<passed, chefGo>>

\* The cook goes quiet: no commit, log line or heartbeat past its stuck-after time.
Stall ==
    /\ phase = "cooking" /\ cook = "working"
    /\ cook' = "stuck"
    /\ UNCHANGED <<phase, passed, chefGo>>

\* The executive chef replaces the stuck cook with a fresh one carrying the same brief.
Replace ==
    /\ phase = "cooking" /\ cook = "stuck"
    /\ cook' = "working"
    /\ UNCHANGED <<phase, passed, chefGo>>

\* The cook plates the slice: committed at its station, report returned.
Serve ==
    /\ phase = "cooking" /\ cook = "working"
    /\ phase' = "tasting" /\ cook' = "done" /\ passed' = FALSE
    /\ UNCHANGED chefGo

\* Every verification lane, run by cooks who did not cook it, reports PASS.
LanesPass ==
    /\ phase = "tasting" /\ ~passed
    /\ passed' = TRUE
    /\ UNCHANGED <<phase, cook, chefGo>>

\* A lane reports ISSUES or BLOCKED: the plate goes back with the lane's evidence.
LaneFinds ==
    /\ phase = "tasting" /\ ~passed
    /\ phase' = "cooking" /\ cook' = "working"
    /\ UNCHANGED <<passed, chefGo>>

\* The executive chef integrates: the merge queue, or a local merge with one version bump.
Integrate ==
    /\ phase = "tasting" /\ passed
    /\ phase' = "integrated"
    /\ UNCHANGED <<cook, passed, chefGo>>

\* The chef says go: merge or push, the kitchen's stop point.
ChefGo ==
    /\ phase = "integrated"
    /\ phase' = "served" /\ chefGo' = TRUE
    /\ UNCHANGED <<cook, passed>>

Served ==
    /\ phase = "served"
    /\ UNCHANGED vars

Next == Brief \/ Stall \/ Replace \/ Serve \/ LanesPass \/ LaneFinds \/ Integrate \/ ChefGo \/ Served

Spec == Init /\ [][Next]_vars

\* Nothing reaches main until every lane passed.
OnlyTastedPlatesReachMain == phase \in {"integrated", "served"} => passed

\* Only the chef sends a plate out.
OnlyTheChefSendsItOut == phase = "served" => chefGo

\* A plate never waits on a cook that is stuck at tasting or later.
NoStuckCookAfterPlating == phase \in {"tasting", "integrated", "served"} => cook = "done"
====
