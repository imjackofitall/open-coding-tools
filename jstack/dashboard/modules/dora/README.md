---
title: DORA
summary: Deploys a week, lead time, change failure rate and time to restore, from git and CI.
---

# DORA

The four DORA keys for the kitchen, from its git history and, when the kitchen names one, its CI runs.
The page shows the four numbers first, each with what it is made of, then deploys a week as bars, then
the last 12 deploys: what each shipped, its lead time and whether it failed.

All four keys look at the last 12 weeks, counted back from now (not calendar weeks).

## How each number is computed

**What a deploy is.** The kitchen says, in its adapter:

- `deploys: "tags"` (the default): each tag whose name matches `tags` (default `^v\d`). Its time is an
  annotated tag's own date, or a lightweight tag's commit date. Its commit is the one the tag points at.
- `deploys: "merges"`: each merge commit on `branch`'s first-parent line. Its time is the merge's commit date.

**Deployment frequency.** The deploys in each of the last 12 weeks, as 12 bars. The number is their
total divided by 12, to one decimal place.

**Lead time for changes.** Deploys are walked oldest first. Each deploy ships every commit reachable
from it that no earlier deploy shipped. A change's lead time is the deploy's time minus the commit's
commit date. Merge commits are not changes and are skipped. The number is the median over every change
shipped by a deploy in the 12 weeks. Each deploy row shows the median of its own changes.

**Change failure rate.** A deploy failed when, after it and within `failure.days` days (default 2), git
has a commit whose subject matches `failure.revert` (default `^Revert\b`) or `failure.fix` (default
`^(fix|hotfix)(\(.*\))?!?:`), or a tag whose name matches `failure.fixTag` (default `hotfix`). A deploy
is decided once it failed or its days are over. The rate is failed over decided deploys in the 12 weeks,
as a whole percent. Deploys still inside their days with nothing against them are left out, so a fresh
deploy neither helps nor hurts the rate.

**Time to restore.** Only with `ci` set: a command the kitchen registers that prints its main branch's CI
runs as a JSON array, each with `conclusion` and `updatedAt` (what `gh run list --json conclusion,updatedAt`
prints). Runs are ordered by `updatedAt`. Cancelled, skipped and unfinished runs are left out. A failure
(`failure`, `timed_out` or `startup_failure`) starts an incident unless one is open; the next `success`
ends it. The number is the median length of the incidents that started in the 12 weeks. An incident
still open is shown as "failed since". Without `ci`, time to restore says "Not measured: no CI" and nothing else.

A key with nothing to measure says so in words (no changes shipped, no deploy decided yet), never zero.

**Tile.** Label `DORA`; value such as `0.5 deploys a week, lead 6 h, 20% failed`. `warn` when the change
failure rate is above 15% or main's CI is failing now; no tone with no deploys in 12 weeks; `bad` and
the badge `failed` when git could not be read. Its `metric` is deploys a week with the 12 weekly counts
as its trend, `good: "up"`.

**History keys** (`record`): `dora.deploysPerWeek`, `dora.leadTimeHours`, `dora.changeFailurePct` and
`dora.restoreHours`. A key not measured is left out, never written as zero.

Requirement DORA-1 is in `index.ts`; `derive.test.ts` checks each key on a small repo with set dates in
`.scratch/test/g3-dora/`.

## Sources

Two read-only git commands (`git.ts`), each with `--no-optional-locks`, from the kitchen's root, each
read once a minute. The branch and mode are fixed when the module is built.

| Command | argv after `git` |
|---|---|
| `dora-deploys`, tags | `for-each-ref --format=%(refname:lstrip=2)%1f%(creatordate:unix)%1f%(objectname)%1f%(*objectname) refs/tags` |
| `dora-deploys`, merges | `log --first-parent --merges --since=26.weeks.ago --format=%H%x1f%ct <branch> --` |
| `dora-graph` | `log --since=26.weeks.ago -n20000 --format=%H%x1f%P%x1f%ct%x1f%s <branch> [--tags] --` |

The graph reaches back 26 weeks, twice the window, so a change made before the window and shipped in it
keeps its commit. A commit older than that is not walked. Tags mode adds `--tags` so a tag off the branch
is walked too. A command that fails or prints something else shows Missing and names it, never zero deploys.

Plus `ci` when set, and the clock.

## Adapter

```ts
import { dora } from "./modules/dora";

const delivery = dora({
  deploys: "tags",          // or "merges"
  tags: "^v\\d",            // tags mode only
  branch: "main",
  failure: { days: 2, revert: "^Revert\\b", fix: "^(fix|hotfix)(\\(.*\\))?!?:", fixTag: "hotfix" },
  ci: "ci-runs",            // optional: a command name in `commands`
});

const config = defineConfig({ /* … */ modules: [/* … */ "dora"] });
export const modules = [/* … */ delivery.module];
export const commands = {
  /* … */
  ...delivery.commands,
  // Only with `ci`. It reads the network, so give it a long TTL.
  "ci-runs": { argv: ["gh", "run", "list", "--branch", "main", "--limit", "200", "--json", "conclusion,updatedAt"], ttl: 300_000 },
};
```

Every field is optional; `dora()` alone counts `v` tags on `main`.
