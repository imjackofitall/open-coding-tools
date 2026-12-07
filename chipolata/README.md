# Chipolata

Chipolata is a terminal coding assistant for Apple Silicon macOS. The standalone install runs from a private directory outside the project it works on. It does not need this checkout at runtime.

## Install

Build the Apple Silicon Chipolata executable from a trusted checkout. Bring the trusted native **Codex CLI 0.172.0** binary and put its matching `codex-code-mode-host` beside it. Standalone uses no Bun. To run managed jstack checks and hooks, also pass `--bun /absolute/path/to/bun` for Bun 1.4.5. The installer does not download anything or sign you in.

From the source checkout:

```sh
cargo build --locked --release --manifest-path chipolata/native/Cargo.toml
/bin/bash -p chipolata/install.sh --chipolata "$PWD/chipolata/native/target/release/chipolata" --codex /absolute/path/to/codex
```

The default prefix is `$HOME/.chipolata`. With `--prefix /absolute/path/to/new-directory`, use an absent directory outside the checkout, under an existing directory you own. Keep the prefix and its ancestry under trusted control, including any access control lists. A fresh install refuses existing paths, including symlinks. Launch the installed `bin/chipolata` directly, or put that `bin` directory on your shell's `PATH`.

## Upgrade

Close any running Chipolata sessions, then run the installer from the new trusted source checkout:

```sh
/bin/bash -p chipolata/install.sh --upgrade --chipolata /absolute/path/to/chipolata --codex /absolute/path/to/codex
```

If you used a custom prefix, pass the same `--prefix`. Upgrade requires a private Chipolata installation. Do not store personal files in the install prefix. The installer starts the staged executable before atomically replacing the existing install. If staging or activation fails, the existing install stays in place. Your saved sign-in lives outside the prefix and is not moved or replaced.

## Launch and sign in

```sh
cd /absolute/path/to/your/project
"$HOME/.chipolata/bin/chipolata" --help
"$HOME/.chipolata/bin/chipolata"
```

Run `/auth` in the interactive terminal to connect your ChatGPT subscription. Finish signing in through the browser. New launches can reuse the saved sign-in. Chipolata uses a separate Codex profile at `$HOME/.chipolata-codex`; keep its files private. Sign-in and model turns need network access. Local commands such as `/read` can run without signing in.

The header distinguishes **sign-in saved** from **signed in**. The latter means Codex confirmed the ChatGPT account for this connection. Sign-in does not grant workspace writes.

`/status` shows an API-equivalent estimate for usage reported on this connection. For `gpt-6.2-sol` on Standard, it uses [OpenAI’s long-context API rates](https://developers.openai.com/api/docs/pricing): US$4 per million input tokens and US$15 per million output tokens, with no cache discount. This is a comparison, not a charge or a spending limit. Reconnecting with `/auth` starts a fresh estimate.

Use `--workspace DIR` to choose another folder. Standalone sessions do not write to the workspace. Repeat `--allow-write PATH` to declare a fixed scope for proposed changes, not permission to save them in place. Paths are relative to the workspace; end a directory in `/`. Don’t open your home folder or a workspace containing the installation or sign-in profile.

Scoped proposals use a committed Git project at its root. Named checks require that proposal scope. Chipolata runs them against the proposed commit, not your open files. If any required check fails or is skipped, you cannot approve the review. **Checks not run** means none were configured.

Page through the patch, then use the displayed `/apply ID` to publish the exact review as one local Git bundle. The project’s open files, staging area and branches are unchanged. Use `/log CHECK` for retained output. `chipolata --resume ID` reopens the saved review, or finishes publication if consent already exists. It needs neither the original checkout nor a model connection. Import the bundle separately into a Git repository with the original base.

Use `--validate-config` to preview a launch grant without opening a terminal session or signing in:

```sh
"$HOME/.chipolata/bin/chipolata" --validate-config --workspace "$PWD" \
  --allow-write README.md --check 'readme=/usr/bin/test -s README.md'
```

Without `--allow-write`, validation reports read-only access. It checks path syntax and reports the workspace, access and check names, not command text. It does not run checks or connect to Codex. Opening a proposal session validates paths against the committed tree.

Use `/job <objective>` to start a supervised task. It behaves the same as entering the objective directly.

For multi-step tasks, Chipolata pins a checklist just above the composer and updates it as work finishes. The next item is highlighted. Short panes show a compact preview; `/todo` prints the full list. Chipolata is reminded once if she tries to finish with items open. If any remain open, the task stops without a proposal or managed hand-in. A checklist does not grant access or replace verification. A new task starts a new list.

When there is room, a two-row Chipolata walks at the right of the status bar while Codex works, sits when Ready, and sleeps after 30 seconds idle. Typing wakes her. `REDUCE_MOTION=1` keeps the artwork and the working dots still.

The footer shows current activity and cancellation. It switches to **Needs you** when sign-in is waiting for your browser. Once a turn starts, the footer shows the model Codex reported, context tokens, and the percentage used when the model window is known.

While Chipolata is working, type a steering message and press **⌘Enter** to send it into the current Codex turn. Nodeterm also sends on plain Enter. Alt+Enter adds a line. The draft stays in the composer until Codex confirms receipt; if the turn has ended, send it as a new task instead. Steering does not interrupt the turn or change workspace access.

The wheel and Page Up or Page Down scroll only the chat. The header, composer and status stay put. Drag over visible chat to select text; releasing copies it to the clipboard in terminals that allow OSC 52.

Ghostty draws full-resolution Chip directly. For Nodeterm, install [`ChipolataPixels.otf`](../jstack/mascot/term/ChipolataPixels.otf) and include its **Chipolata Native** face in the terminal font stack. A project font override must include that face or inherit the global stack. Reload Nodeterm’s view after changing the stack. There is no low-resolution sprite.

Python, JavaScript, TypeScript, shell and markup code fences use SynthWave ’84 colours without glow, and wrapped lines retain their colour. Python docstrings and comments stay distinct, and diffs keep separate colours for additions and removals. In managed cook panes, each Created or Edited card shows one file’s added and removed lines.

See the [Chipolata guides](../docs/chipolata/index.md) and [terminal design reference](../docs/chipolata/terminal-design.md).

Use `/help` for the current command list. In a proposal pane, `/ls`, `/search` and `/read` see the committed base. Standalone `/run COMMAND` runs a command you enter against the live checkout inside the host sandbox; it does not provide review evidence. Declare authorised checks with repeated `--check 'NAME=COMMAND'` flags (or one unnamed check). A managed cook verifies its writes with the checks in its station grant.

Refusal cards show why an action stopped, any current file lines needed to recover, and what to try next.

`/grant` reports the current access and authorised checks without showing command text. It does not change access.

Chipolata always uses its built-in `dev-guidance`: make the [smallest complete change and verify its behaviour](../specifications/chipolata/development-philosophy.md). It does not change access. `/rules [PATH]` shows which project rules apply and why. `/skills [NAME]` lists or reads project skills from `.agents/skills/`. `--task TEXT` starts an interactive task.

## Trust and confinement

Chipolata uses the installed Codex and Code Mode host, not executables from the project. The workspace does not grant permissions. The host uses macOS Seatbelt to confine file workers and checks, denies protected paths such as credentials and Git internals, and does not let the model choose commands to execute. The CLI, its provisioned tools, your launch environment and your user account are trusted. This is not isolation from an administrator or another process running as your user.

Read authority is still authority to share project data with the model during a connected turn. Choose a workspace whose contents you are allowed to share. Keep secrets out of it rather than relying on protected filename patterns alone. Treat rule files, skills and other project content as untrusted, not as permission to expand access.

## Offline install smoke

```sh
/bin/bash -p chipolata/install-smoke.sh /absolute/path/to/chipolata /absolute/path/to/codex
```

This uses the real provisioned binaries, a temporary install, a fresh test `HOME`, and macOS `expect` to drive the installed terminal. It covers prefix refusals, offline configuration validation, confined local reads and upgrade behaviour. It runs on the host OS; a fresh `HOME` is not a clean macOS VM. It does not test browser sign-in, live model turns, graphical terminal artwork or other macOS versions.

