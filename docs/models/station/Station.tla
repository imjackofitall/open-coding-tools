---- MODULE Station ----
\* One station (a worktree with a lease), a first cook A and a replacement cook B.
\* The executive chef reclaims the lease of a cook that went quiet and gives the station to B.
\* The rule: only the cook holding the lease edits the station.
\* CheckLease = FALSE models a cook that does not check its lease on waking.

CONSTANT CheckLease
VARIABLES holder, a, b
vars == <<holder, a, b>>

TypeOK ==
    /\ holder \in {"none", "A", "B"}
    /\ a \in {"waiting", "working", "quiet", "stopped", "done"}
    /\ b \in {"waiting", "working", "done"}

Init ==
    /\ holder = "none"
    /\ a = "waiting"
    /\ b = "waiting"

\* Cook A takes the free station.
AClaims ==
    /\ holder = "none" /\ a = "waiting"
    /\ holder' = "A" /\ a' = "working"
    /\ UNCHANGED b

\* Cook A goes quiet: no commit, log line or heartbeat past its stuck-after time.
AGoesQuiet ==
    /\ a = "working"
    /\ a' = "quiet"
    /\ UNCHANGED <<holder, b>>

\* The executive chef sees a stale heartbeat and frees the lease.
Reclaim ==
    /\ holder = "A" /\ a = "quiet"
    /\ holder' = "none"
    /\ UNCHANGED <<a, b>>

\* Cook B takes the freed station with A's brief.
BClaims ==
    /\ holder = "none" /\ a \in {"quiet", "stopped"} /\ b = "waiting"
    /\ holder' = "B" /\ b' = "working"
    /\ UNCHANGED a

\* Cook A wakes. It checks its lease before its next edit: still held, it carries on; gone, it stops.
AWakes ==
    /\ a = "quiet"
    /\ a' = IF holder = "A" \/ ~CheckLease THEN "working" ELSE "stopped"
    /\ UNCHANGED <<holder, b>>

AFinishes ==
    /\ a = "working" /\ holder = "A"
    /\ a' = "done" /\ holder' = "none"
    /\ UNCHANGED b

BFinishes ==
    /\ b = "working" /\ holder = "B"
    /\ b' = "done" /\ holder' = "none"
    /\ UNCHANGED a

Finished ==
    /\ holder = "none" /\ (a = "done" \/ b = "done") /\ a /= "quiet"
    /\ UNCHANGED vars

Next == AClaims \/ AGoesQuiet \/ Reclaim \/ BClaims \/ AWakes \/ AFinishes \/ BFinishes \/ Finished

Spec == Init /\ [][Next]_vars

\* Scenes: the same actions, a part of the story at a time, so each chart stays small.
\* Every scene is checked against the same rule; Spec, the whole story, is checked too.

\* One cook, and nobody reclaims: A cooks, goes quiet, wakes, plates.
OneCookNext == AClaims \/ AGoesQuiet \/ AWakes \/ AFinishes \/ Finished

\* The executive chef reclaims a quiet cook's lease; no fresh cook arrives yet, so a stopped
\* cook leaves the station free and waiting.
Waits ==
    /\ holder = "none" /\ a = "stopped" /\ b = "waiting"
    /\ UNCHANGED vars
ReclaimNext == OneCookNext \/ Reclaim \/ Waits

\* A fresh cook takes over, from the moment the lease was reclaimed.
Reclaimed ==
    /\ holder = "none"
    /\ a = "quiet"
    /\ b = "waiting"

\* Only the lease holder edits the station.
OnlyTheHolderEdits ==
    /\ (a = "working" => holder = "A")
    /\ (b = "working" => holder = "B")
====
