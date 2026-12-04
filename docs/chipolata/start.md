---
title: Get started with Chipolata
nav: Get started
summary: Install the preview, inspect a project offline and connect your ChatGPT subscription when you’re ready to chat.
order: 10
---

## Install on a Mac

Use an Apple Silicon Mac and a trusted checkout of [Open Coding Tools](https://github.com/imjackofitall/open-coding-tools). Chipolata needs native [Bun 1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) and [Codex CLI 0.172.0](https://github.com/openai/codex/releases/tag/rust-v0.172.0). For Codex, use the Apple Silicon binary and its matching `codex-code-mode-host` from that release. Put the helper beside the Codex binary under that exact name. An npm launcher script is not the binary the installer needs.

From the Open Coding Tools checkout, pass the absolute paths to those binaries:

```sh
/bin/bash -p chipolata/install.sh \
  --bun /absolute/path/to/bun \
  --codex /absolute/path/to/codex
```

This installs to `~/.chipolata`; it does not download anything or sign you in. Use `--prefix` for a different, unused directory outside the checkout. Once installed, you can run it without the checkout.

## Open a project

```sh
cd /path/to/your/project
"$HOME/.chipolata/bin/chipolata"
```

You should see **Read-only**. Try `/grant` to confirm the project folder and `/ls` to list visible files. If the project has a README, `/read README.md:1-10` shows its first lines and the anchors used for edits. These commands work offline. Don’t open your home directory as the project.

## Send your first task

Type `/auth` and finish signing in through the browser. If the browser doesn’t open, use the link shown in the terminal. Chipolata remembers the sign-in for new panes. **Sign-in saved** means credentials are available; **signed in** means Codex confirmed the current connection. Neither changes **Read-only**.

Try: “Read the README and tell me the smallest way to check a change. Don’t edit anything.” Then follow [Work in a session](/chipolata/work/) when you’re ready to make a change.

To upgrade, close Chipolata and run the installer again with `--upgrade` and the same prefix. Your sign-in and sessions are stored separately. `NO_COLOR=1` selects a line-based display.
