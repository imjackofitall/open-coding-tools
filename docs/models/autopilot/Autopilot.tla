---- MODULE Autopilot ----
\* One PR under pstack's autopilot-full playbook, from the owner's first push to merge.
\* A verdict covers one patch and green CI covers one head (autopilot-full.md).

VARIABLES stage, ci, verdict, operatorGate
vars == <<stage, ci, verdict, operatorGate>>

TypeOK ==
    /\ stage \in {"building", "codeReady", "verifying", "mergeReady", "merged"}
    /\ ci \in {"none", "running", "green", "red"}
    /\ verdict \in {"none", "pass", "fail"}
    /\ operatorGate \in BOOLEAN

Init ==
    /\ stage = "building" /\ ci = "none" /\ verdict = "none"
    /\ operatorGate \in BOOLEAN   \* TRUE when the operator named this PR as theirs

\* The owner finishes the code, strips slop and comments, rebases and reports the head.
CodeReady ==
    /\ stage = "building"
    /\ stage' = "codeReady" /\ ci' = "running" /\ verdict' = "none"
    /\ UNCHANGED operatorGate

\* The swarm, which never wrote the code, verifies the code-ready head.
SwarmStarts ==
    /\ stage = "codeReady"
    /\ stage' = "verifying"
    /\ UNCHANGED <<ci, verdict, operatorGate>>

SwarmPasses == stage = "verifying" /\ verdict = "none" /\ verdict' = "pass" /\ UNCHANGED <<stage, ci, operatorGate>>
SwarmFails  == stage = "verifying" /\ verdict = "none" /\ verdict' = "fail" /\ UNCHANGED <<stage, ci, operatorGate>>

CiGreen == ci = "running" /\ ci' = "green" /\ UNCHANGED <<stage, verdict, operatorGate>>
CiRed   == ci = "running" /\ ci' = "red"   /\ UNCHANGED <<stage, verdict, operatorGate>>

\* A fix round: a new head, so CI and the verdict start again.
FixRound ==
    /\ stage = "verifying" /\ (verdict = "fail" \/ ci = "red")
    /\ stage' = "building" /\ ci' = "none" /\ verdict' = "none"
    /\ UNCHANGED operatorGate

MergeReady ==
    /\ stage = "verifying" /\ verdict = "pass" /\ ci = "green"
    /\ stage' = "mergeReady"
    /\ UNCHANGED <<ci, verdict, operatorGate>>

\* Trunk moved under the patch: rebase, a new head, CI again (the verdict carries by patch-id).
Rebase ==
    /\ stage = "mergeReady"
    /\ ci' = "running"
    /\ stage' = "verifying"
    /\ UNCHANGED <<verdict, operatorGate>>

\* The owner merges only what the swarm verified, green on the head that lands,
\* and never a PR the operator kept as theirs.
Merge ==
    /\ stage = "mergeReady" /\ ci = "green" /\ verdict = "pass" /\ ~operatorGate
    /\ stage' = "merged"
    /\ UNCHANGED <<ci, verdict, operatorGate>>

Stays == (stage = "merged" \/ (stage = "mergeReady" /\ operatorGate)) /\ UNCHANGED vars

Next == CodeReady \/ SwarmStarts \/ SwarmPasses \/ SwarmFails \/ CiGreen \/ CiRed \/ FixRound \/ MergeReady \/ Rebase \/ Merge \/ Stays

Spec == Init /\ [][Next]_vars

\* Scenes: the same actions, a part of the story at a time, so each chart stays small.
\* Every scene is checked against the same rules; Spec, the whole story, is checked too.

\* A PR that is not the operator's, starting with the owner building.
Owners ==
    /\ stage = "building" /\ ci = "none" /\ verdict = "none"
    /\ operatorGate = FALSE

\* Nothing goes wrong: the swarm passes, CI goes green, the owner merges.
HappyNext == CodeReady \/ SwarmStarts \/ SwarmPasses \/ CiGreen \/ MergeReady \/ Merge \/ Stays

\* What goes wrong before landing: a bug or a red CI sends the PR back for a fix round.
\* Landing is the next scene, so a verified, green PR waits here.
AwaitsLanding ==
    /\ stage = "verifying" /\ verdict = "pass" /\ ci = "green"
    /\ UNCHANGED vars
ProblemsNext == CodeReady \/ SwarmStarts \/ SwarmPasses \/ SwarmFails \/ CiGreen \/ CiRed \/ FixRound \/ AwaitsLanding

\* Landing, from a verified, green PR: trunk moves under it, and the operator's own PR stops short.
Verified ==
    /\ stage = "verifying" /\ verdict = "pass" /\ ci = "green"
    /\ operatorGate \in BOOLEAN
LandingNext == CiGreen \/ MergeReady \/ Rebase \/ Merge \/ Stays

MergedOnlyVerifiedAndGreen == stage = "merged" => (verdict = "pass" /\ ci = "green")
OperatorPrsNeverMerge == operatorGate => stage /= "merged"
====
