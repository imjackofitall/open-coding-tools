---
title: Git
summary: Branch against the remote, uncommitted paths, worktrees, last commits and submodules.
---

# Git

The kitchen's repository as git reports it, what needs the chef first:

1. **Branch**: its name, or the commit a detached HEAD is at.
2. **Remote**: ahead and behind the branch's upstream on the kitchen's remote. No network: the counts
   are from the last fetch, and the page says so. A branch that tracks nothing, tracks another remote,
   or whose upstream is gone says that in words, never as zero.
3. **Uncommitted**: the count of changed, untracked and conflicted paths (`git status` entries). A moved
   submodule pointer counts as one.
4. **Submodules**: each one's path and whether its checkout is at the commit the kitchen records,
   moved off it, not checked out, or in conflict. Moved and conflicted ones sort first.
5. **Worktrees**: each one's folder name (its full path on hover), branch or detached commit, and the
   age of its last commit, newest first. The checkout the display reads is marked "this checkout".
   Locked and prunable worktrees are marked. Archived stations and detached checkouts are collapsed separately.
6. **Last commits**: the last 10 on the branch, with author and age.

Badge: the uncommitted count; with a clean tree, `unpushed` when the branch is ahead; `failed` when
`git status` fails. Tile: the branch, and what is uncommitted, unpushed, behind or off; `warn` when any
of those, or when the branch does not track the kitchen's remote.

A command that fails or prints something else shows Missing and names the command. Requirement GIT-1
is in `index.ts`; `derive.test.ts` checks it against real git in `.scratch/test/m3-git/`.

## Sources

Six read-only commands, each `execFile("git", …)` with fixed argv from the kitchen's root, each with
`--no-optional-locks` so a poll never takes `index.lock` from a cook:

| Command | argv after `git` | TTL |
|---|---|---|
| `git-status` | `status --porcelain=v2 --branch` | 5 s |
| `git-worktrees` | `worktree list --porcelain` | 15 s |
| `git-tips` | `log --no-walk --all --format=%H%x1f%ct` (every ref tip and every worktree's HEAD, with its commit time) | 15 s |
| `git-log` | `log -n10 --format=%h%x1f%ct%x1f%an%x1f%s` | 10 s |
| `git-submodules` | `submodule status` | 15 s |
| `git-here` | `rev-parse --show-toplevel` (the checkout to mark; when it fails, none is marked) | 60 s |

## Adapter

None. The remote comes from `dash.config.ts`'s `repo.remote`; the root is `repo.root`, where the core
runs every command. `dash init` wires it. By hand, in the kitchen's `dash.config.ts`:

```ts
import { commands as gitCommands, git } from "./modules/git";

const config = defineConfig({ /* … */ modules: [/* … */ "git"] });
export const modules = [/* … */ git(config.repo)];
export const commands = { /* … */ ...gitCommands };
export default config;
```
