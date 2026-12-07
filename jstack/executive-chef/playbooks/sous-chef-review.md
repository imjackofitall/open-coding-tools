# The fault review

Faults have built up, or the chef asks for a review. Run it every few days. Source: jstack's
`docs/jstack/detective-chip.md`.

1. **Watch.** Collect new faults since the last review: what the chef corrected, what a lane caught, what
   a cook had to rediscover. Sources: the trails' `ISSUES` and `refused` rows, and the chef's corrections.
2. **Log.** Each fault gets one entry in the fault log (`{kitchen: fault log path}`): date, source (chef,
   lane, rediscovered or coordinator), cause, station, and the kitchen change that removed it (empty for now).
   The cause is one of the short list in the display's faults module (`CAUSES`: built-before-research,
   guessed-the-chef, claimed-before-reading, two-on-one-thing, cook-unseen, rule-only-in-prose,
   check-missed-it, done-by-hand, cost-the-chef-attention), so faults that share a cause show; and a trail row
   names the fault's id. The faults module's `check` holds a log to all three. Fix nothing one fault at a time.
3. **Group.** Group the log by cause (`{kitchen: fault grouping command}`).
4. **Sample.** Pick a sample of landed hand-ins for the chef to look at closely, and list them in the report.
5. **Change the kitchen.** For each cause several cooks share, open a slice that changes the kitchen, as
   high on this list as it goes: architecture or data structures, then a lint rule or a test, then a hook
   or a script, then a line in a skill. A one-off mistake needs nothing. A correction the chef gave twice
   becomes a rule in the kitchen, never agent memory. A change to a part jstack ships lands in jstack first.
6. Write one trail row per cause:
   `--phase review --decision "<change> for <cause>" --why "<n> faults" --evidence "<fault ids>" --result waiting`.

**Stop when** every new fault is logged and grouped, each shared cause has a kitchen-change slice open or
a written reason why not, and the chef has the sample list.
