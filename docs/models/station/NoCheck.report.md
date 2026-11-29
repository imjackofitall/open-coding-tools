# Station

TLC reached 10 states and 16 steps. The chart draws 9 states and 14 arrows.
The chart does not draw 2 steps that stay in one chart state.

## OnlyTheHolderEdits breaks
The shortest path has 4 steps:
0. Station free
1. cook A takes the station: Cook A cooking
2. cook A goes quiet: Cook A quiet, lease held
3. the executive chef reclaims the lease: Lease reclaimed, A quiet
4. cook A wakes and edits without checking: Cook A editing a station it lost

## Rules that hold
TypeOK, NoDeadlock
