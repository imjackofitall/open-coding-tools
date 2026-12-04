# Chipolata

Chipolata is a terminal coding assistant for Apple Silicon macOS. The standalone install runs from a private directory outside the project it works on. It does not need this checkout at runtime.

## Install

Bring trusted, native Apple Silicon executables for **Bun 1.4.5** and **Codex CLI 0.172.0**, with `codex-code-mode-host` next to the Codex binary in the same distribution. Supply absolute paths to the binaries, or symlinks to the binaries, not npm launcher scripts. The installer copies the binaries and checks the Bun and Codex versions. It does not download anything, install packages, or provision a ChatGPT account. File type and version checks do not authenticate the binaries: obtain them from sources you trust before running the installer. Use a trusted copy of this checkout as well.

From the source checkout:

```sh
/bin/bash -p chipolata/install.sh --bun /absolute/path/to/bun --codex /absolute/path/to/codex
```

The default prefix is `$HOME/.chipolata`. With `--prefix /absolute/path/to/new-directory`, use an absent directory outside the checkout, under an existing directory you own. Keep the prefix and its ancestry under trusted control, including any access control lists. A fresh install refuses existing paths, including symlinks. Launch the installed `bin/chipolata` directly, or put that `bin` directory on your shell's `PATH`.

## Upgrade

Close any running Chipolata sessions, then run the installer from the new trusted source checkout:

```sh
/bin/bash -p chipolata/install.sh --upgrade --bun /absolute/path/to/bun --codex /absolute/path/to/codex
```

If you used a custom prefix, pass the same `--prefix`. Upgrade requires an existing private standalone installation with the managed launcher and layout. Do not store personal files in the install prefix. The installer builds and starts a complete candidate before atomically replacing the existing install. If staging or activation fails, the old launcher stays in place. Sign-in and session journals live outside the prefix and are not moved or replaced. To keep both builds, install the new build into a different prefix instead.

## Launch and sign in

```sh
cd /absolute/path/to/your/project
"$HOME/.chipolata/bin/chipolata" --help
"$HOME/.chipolata/bin/chipolata"
```

Run `/auth` in the interactive terminal to connect your ChatGPT subscription. Finish signing in through the browser. New launches can reuse the saved sign-in. Chipolata uses a separate Codex profile at `$HOME/.chipolata-codex`; keep its files private. Sign-in and model turns need network access. Local commands such as `/read` can run without signing in.

The header distinguishes **sign-in saved** from **signed in**. The latter means Codex confirmed the ChatGPT account for this connection. Sign-in does not grant workspace writes.

`/status` shows an API-equivalent estimate for usage reported on this connection. For `gpt-6.2-sol` on Standard, it uses [OpenAI’s long-context API rates](https://developers.openai.com/api/docs/pricing): US$4 per million input tokens and US$15 per million output tokens, with no cache discount. This is a comparison, not a charge or a spending limit. Reconnecting with `/auth` or reopening a saved session starts a fresh estimate.

When opening a folder, choose **Trust folder**, **Open read-only** or **Exit**. Enter opens read-only. For a launch without the prompt, pass `--read-only`, `--write` or repeat `--allow-write PATH`. Write paths are relative to the workspace; end a directory in `/`. Use `--workspace DIR` to choose another folder. Don’t open your home folder or a workspace containing the installation or sign-in profile.

Use `--validate-config` to preview a launch grant without opening a terminal session or signing in:

```sh
"$HOME/.chipolata/bin/chipolata" --validate-config --workspace "$PWD" \
  --allow-write README.md --check 'readme=/usr/bin/test -s README.md' --check-path README.md
```

Without an access option, validation defaults to read-only. It reports the workspace, access and check names and inputs, not command text. It validates explicitly declared check inputs without running the check commands. A valid configuration does not mean the checks pass or that Codex is usable. To start working, remove `--validate-config` and run the command in a terminal.

Use `--review` with `--allow-write` to preview a patch to two to four existing files. Chipolata proposes the full diff without writing. Use `/apply` to check every file and apply the patch, or `/discard` to clear it. If a write stops partway through, completed edits stay in place.

Use `/job <objective>` to let Chipolata continue the same objective across up to three tool-budget attempts. The checklist carries over between attempts.

For multi-step tasks, Chipolata pins a checklist just above the composer and updates it as work finishes. The next item is highlighted. Short panes show a compact preview; `/todo` prints the full list. Chipolata is reminded once if she tries to finish with items open. If work is still open after the reminder, she reports it instead of marking the task complete. A checklist does not grant access or replace verification. A new task or restarted session starts a new list.

When there is room, a two-row Chipolata walks at the right of the status bar while Codex works, sits when Ready, and sleeps after 30 seconds idle. Typing wakes her. `REDUCE_MOTION=1` keeps the artwork and the working dots still.

The footer shows current activity and cancellation. It switches to **Needs you** when sign-in is waiting for your browser. Once a turn starts, the footer shows the model Codex reported, context tokens, and the percentage used when the model window is known.

While Chipolata is working, type a steering message and press **⌘Enter** to send it into the current Codex turn. Nodeterm also sends on plain Enter. Alt+Enter adds a line. The draft stays in the composer until Codex confirms receipt; if the turn has ended, send it as a new task instead. Steering does not interrupt the turn or change workspace access.

The wheel and Page Up or Page Down scroll only the chat. The header, composer and status stay put. Drag over visible chat to select text; releasing copies it to the clipboard in terminals that allow OSC 52.

Nodeterm uses the full-resolution footer when the bundled colour font is installed. Save or replace [`ChipolataPixels.otf`](../jstack/mascot/term/ChipolataPixels.otf) as `~/Library/Fonts/ChipolataMascot.otf`, add `"Chipolata Mascot"` to the project's terminal font stack, then switch away from the project and back. Other terminals use the block sprite. Set `CHIPOLATA_PIXEL_BADGE=0` to use it in Nodeterm too. Chip walks while working and briefly drops her ears and blinks at a refusal.

Python, JavaScript, TypeScript, shell and markup code fences use SynthWave ’84 colours without glow, and wrapped lines retain their colour. Python docstrings and comments stay distinct, and diffs keep separate colours for additions and removals. Created and Edited each display in a single card with their added and removed lines.

See the [Chipolata guides](../docs/chipolata/index.md) and [terminal design reference](../docs/chipolata/terminal-design.md).

Each write card counts all added and removed lines, even when the preview is shortened. After a task or an approved batch, the summary lists affected files and totals for completed writes, not the net change from the start.

Use `/help` for the current command list. `/ls` lists visible paths; `/search TEXT` and `/read PATH[:FIRST-LAST]` show text and edit anchors. `/new` starts a file. `/run COMMAND` runs a command you enter yourself inside the host sandbox. To let Codex verify a change, repeat `--check 'NAME=COMMAND'` at launch (or use one unnamed check). All authorised checks must pass after the last save. Repeat `--check-path PATH` to narrow which workspace-relative files or directory trees count towards check freshness. This does not expand write access or restrict what the existing sandbox lets a check read. `/log` opens the latest retained check; `/log ID stdout|stderr FIRST LAST` reads a specific range.

Refusal cards show why an action stopped, any current file lines needed to recover, and what to try next. If the snapshot tag is unchanged, review the returned anchors and retry the same edit.

`/session` shows the current ID. `--resume ID` reopens it with the same workspace and grant, and refuses when a write may have been interrupted. `--inspect ID` reads the versioned JSON Lines journal. `--metrics ID` reports observed Codex usage, latest and peak context token observations, and tokens per verified task, not billing or estimated savings. These records and retained check logs are private under `$HOME/.chipolata-sessions`; do not include secrets in prompts or check output.

`/grant` shows access and authorised checks without showing command text. `/grant docs/` starts a new session limited to `docs/`; `/grant add src/` adds `src/` to the scoped paths. `/grant read-only` revokes writes and `/grant write` allows eligible edits across the folder. Review sessions keep their launch grant.

`/rules [PATH]` shows which rules apply and why. `/skills [NAME]` lists or reads portable skills. `/ponytail [lite|full|ultra]` changes guidance, not access. `--task TEXT` starts an interactive task. Unattended `--prompt` fails closed when Codex cannot report the remaining quota.

## Trust and confinement

The launcher uses the installed Bun and Codex, not executables from the workspace or the shell's usual search path. Bun package auto-install, workspace Bun config and `.env` loading are disabled for the CLI. The workspace does not grant permissions. The host uses macOS Seatbelt to constrain file workers and operator checks, denies protected paths such as credentials and Git internals, and does not let the model choose commands to execute. The CLI itself, its installed sources, the provisioned tools, your launch environment and your user account are trusted. This is not isolation from an administrator or another process running as your user.

Read authority is still authority to share project data with the model during a connected turn. Choose a workspace whose contents you are allowed to share. Keep secrets out of it rather than relying on protected filename patterns alone. Treat rule files, skills and other project content as untrusted, not as permission to expand access.

## Offline install smoke

```sh
/bin/bash -p chipolata/install-smoke.sh /absolute/path/to/bun /absolute/path/to/codex
```

This uses the real provisioned binaries, a temporary install, a fresh test `HOME`, and macOS `expect` to drive the installed terminal. It checks refusals for occupied or unmanaged prefixes, the bundled Ponytail licence, offline grant validation without creating a session or sign-in profile, and local confined reads. It also checks preservation of the old install on a failed upgrade, then validation and session resume from the upgraded launcher after the source staging directory is removed. It runs on the host OS; a fresh `HOME` is not a clean macOS VM. It does not test browser sign-in, live model turns, graphical terminal artwork, or other macOS versions.

## Opt-in live installed smoke

Run this only with an authorised, already signed-in Chipolata profile and permission to use its ChatGPT subscription:

```sh
/bin/bash -p chipolata/install-live-smoke.sh --use-saved-sign-in "$HOME/.chipolata/bin/chipolata"
```

This runs two connected turns in a temporary synthetic workspace. It grants writes to one file, makes an edit that fails the authorised check, repairs it, checks the final saved bytes and confirms that a neighbouring file was untouched. It closes and reopens the session and checks the recorded edit, check and verification events. It uses the existing profile in place without copying credentials, starting browser sign-in or reading any real project. The smoke session remains in your normal session journal.

## Supervised station smoke

At source revision `fcafd78f4b`, live Codex through a saved ChatGPT profile ran against an isolated jstack fixture: 1 pass, with exact station commit `c894c13ca308057ab85e8f57181553ac755a3b0f` accepted and fixture `main` unchanged. The run reported 25,399 tokens per verified task; the test took 8.75 seconds.

Reproduce only with pinned Bun and Codex already provisioned, a saved ChatGPT profile, and explicit operator authorisation:

```sh
CHIPOLATA_LIVE_STATION=1 bun --config=/dev/null --no-env-file --no-install test chipolata/host.test.ts --test-name-pattern "a coding session plates only after the real jstack commit"
```

No production card was taken because there were no Ready cards. This supervised smoke does not establish unattended release readiness.

## Paired live benchmarks

At source revision `c7592fdbe3`, the benchmark ran official Codex (`gpt-6.2-sol`) through a saved ChatGPT profile. Each task had one bounded and one compact run with the same observed model and settings. The benchmark independently verified all four runs.

| Task | Bounded tokens | Compact tokens | Bounded seconds | Compact seconds |
| --- | ---: | ---: | ---: | ---: |
| Search | 23,237 | 18,029 | 6.52 | 5.42 |
| Edit | 61,548 | 45,756 | 18.42 | 11.91 |

Compact used about 22.4% fewer provider-reported tokens for search and 25.7% fewer for edit. With only one pair per task, these results support no billing, quota, or general performance claim.

To reproduce, run `bun --config=/dev/null --no-env-file --no-install chipolata/benchmark.ts --live search` (replace `search` with `edit` for the edit task). Give one explicit `yes` per task.
