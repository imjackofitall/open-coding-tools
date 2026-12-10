---
title: Get started with Chipolata
nav: Get started
summary: Install Chipolata, open a project and send your first task.
order: 10
---

## Install on a Mac

Use an Apple Silicon Mac, [Ghostty 1.4 or later](https://ghostty.org/download), and a trusted checkout of [Open Coding Tools](https://github.com/imjackofitall/open-coding-tools). Bring the native [Codex CLI 0.172.0](https://github.com/openai/codex/releases/tag/rust-v0.172.0) binary and put its matching `codex-code-mode-host` beside it. An npm launcher script is not the binary the installer needs. Standalone Chipolata does not require Bun; add `--bun /absolute/path/to/bun` with Bun 1.4.5 only for managed jstack checks and hooks.

From the Open Coding Tools checkout, build and install:

```sh
cargo build --locked --release --manifest-path chipolata/native/Cargo.toml
/bin/bash -p chipolata/install.sh \
  --chipolata "$PWD/chipolata/native/target/release/chipolata" \
  --codex /absolute/path/to/codex
```

This installs to `~/.chipolata`; it does not download anything or sign you in. Use `--prefix` for a different, unused directory outside the checkout. Once installed, you can run it without the checkout.

## Open a project

Ghostty draws Chip; Nodeterm leaves her slot empty. Neither needs a mascot font.

```sh
cd /path/to/your/project
"$HOME/.chipolata/bin/chipolata"
```

Standalone Chipolata opens without permission to write to the project. Before signing in, use `/grant` to see your access, `/ls` to list visible files, and `/read README.md:1-10` to read the start of a README. These commands work offline. Don’t open your home directory as the project. Use `/quit` to close the session.

## Preview what you’ll grant

From your project, run:

```sh
"$HOME/.chipolata/bin/chipolata" --validate-config \
  --allow-write README.md --check 'heading=/usr/bin/grep -qx "# Project setup" README.md'
```

Replace `README.md` and the command with the file and check for your task. The preview checks path syntax and shows your fixed proposal scope and check names. It does not run the check or sign in. Remove `--validate-config` to open the session. For proposals, open a committed Git project at its root; the scope must match existing files at that commit.

## Send your first task

Model chat currently uses Codex with a ChatGPT subscription. Run `/auth` and finish signing in through the browser with your ChatGPT account, not an API key. If the browser doesn’t open, use the link in the terminal. **Signed in** means the connection is confirmed. Close and reopen Chipolata to check that it reuses your sign-in. **Sign-in saved** means the credentials are on disk; it is not a new connection confirmation. Signing in doesn’t grant write access.

Try: “Read the README and tell me the smallest way to check a change.” See [Work in a session](/chipolata/work/) for sending follow-ups and navigating the terminal.

To upgrade, close Chipolata and run the installer again with `--upgrade` and the same prefix. Your saved sign-in is stored separately.

## Run the executive chef

Chiperus is Chipolata in its executive chef mode. It looks after one kitchen, and starts only at the root of that kitchen's main checkout, with a live binding and a cook limit and park time under `[team]` in `kitchen.config`. The binding is the chef's signed record that makes the project a kitchen, in `.git/jstack/binding.json`: you sign it with `jstack binding sign`, and it goes live once `jstack plans cutover` has moved the board into the bound plans checkout. The kitchen must be installed with `jstack init`: every read and write goes through your installed jstack, never a copy in the checkout or on your `PATH`.

Chiperus signs every request to jstack with its own key, which it makes and keeps in your Keychain. Before the first start, run it once to have it name the key:

```sh
"$HOME/.chipolata/bin/chipolata" --executive-chef --validate-config
```

It exits 2 and prints the command that grants the key. Run that command in the kitchen's main checkout, with the Keychain account that holds your jstack owner key:

```sh
jstack actor grant --public-key KEY --owner ACCOUNT
```

Each grant raises the grant's generation, and jstack then refuses requests signed with an older key. To change keys, revoke the grant with `jstack actor revoke --owner ACCOUNT`, start Chiperus to have it name a new key, and grant that one. If a grant stops halfway, Chiperus keeps using the key the current grant names. Chiperus removes a key only once jstack says the grant names another key, or none; if the grant is missing, it keeps its key and names it again.

```sh
"$HOME/.chipolata/bin/chipolata" --executive-chef --validate-config
"$HOME/.chipolata/bin/chipolata" --executive-chef
```

The first line reports the kitchen, its binding and paths, and from jstack whether the kitchen is on or off, its cook limit, park time and cooks' model, and names anything missing, without opening a pane or signing in. The second opens the pane. If the checkout has no binding or its binding is not yet live, its Chiperus has no granted key, or another executive chef already runs for the kitchen, it exits 2 with the reason and the next step.

To keep Chiperus and her cooks on the Nodeterm canvas, start the **Chiperus** agent node at the kitchen root. Its launcher (`chipolata/chiperus-ghostty.sh`) starts Chiperus in the node and opens a Ghostty window at the node's terminal size, unless one is already attached. Use either view to talk to Chiperus. If you resize either view, the shared pane fits the smaller one. Ghostty draws Chip at full resolution in the pane's bottom-right slot. Closing Ghostty detaches that view without stopping Chiperus.

Before the pane opens, Chiperus sorts out anything a stop left half done, from jstack's records alone. It closes each decision it planned but never recorded a result for: with jstack's answer if jstack carried it out, or as never sent if jstack never received it, which jstack then refuses for good. Then it reads the kitchen's event log from where it last stopped, or from the start after the log was reset. Starting it again repeats nothing.

Chiperus writes each trail row as one commit on the plans branch. jstack refuses a row while the branch holds a commit it didn't make, such as a direct commit to the plans checkout, and names that commit. Check it, then adopt the branch's tip as the writer's own, in the kitchen's main checkout:

```sh
jstack plans adopt COMMIT --operation ID --owner ACCOUNT
```

A new kitchen's plans branch needs the same adoption before its first row.

The header says whether the kitchen is on or off, and the status strip shows how many cooks are working and parked, both as jstack reports them. Until jstack can switch a kitchen on, it is off and no cooks run. The status refreshes every 10 seconds while the pane is open, once any tool call that is running finishes. Chiperus reads the checkout, its trail, its own operations and the kitchen's events, runs commands in a confined shell with no network, records each decision in the kitchen's trail before and after it acts, and asks you questions in a card you answer with a number or your own words. When the sandbox itself records a refused write to the project or a network connection, the command stops and Chiperus is told the sandbox refused it. A command that fails or is stopped for any other reason is reported as its own failure. While a question waits, `/status`, `/help`, `/grant`, `/todo` and `/quit` still work. When a card is done or blocked, Chiperus reports once: pictures first, then what landed, what is unverified and what waits on you. Questions and done or blocked cards are kept for your phone in the session journal, but nothing sends them yet. It doesn't open cooks yet.
