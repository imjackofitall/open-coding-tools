---
title: Get started with Chipolata
nav: Get started
summary: Install Chipolata, open a project and send your first task.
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

Press Enter to **Open read-only**, or choose **Trust folder** to allow eligible edits. Before signing in, use `/grant` to see your access, `/ls` to list visible files, and `/read README.md:1-10` to read the start of a README. These commands work offline. Don’t open your home directory as the project. Use `/quit` to close the session.

## Preview what you’ll grant

From your project, run:

```sh
"$HOME/.chipolata/bin/chipolata" --validate-config \
  --allow-write README.md --check 'heading=/usr/bin/grep -qx "# Project setup" README.md' --check-path README.md
```

Replace `README.md` and the command with the file and check for your task. The preview shows your workspace, write scope, named checks and which inputs count towards check freshness. It does not show the command, run the check, sign in or create a session. With no access option it defaults to read-only. Once the grant looks right, remove `--validate-config` to open a session with those settings.

## Send your first task

Model chat currently uses Codex with a ChatGPT subscription. Run `/auth` and finish signing in through the browser with your ChatGPT account, not an API key. If the browser doesn’t open, use the link in the terminal. **Signed in** means the connection is confirmed. Close and reopen Chipolata to check that it reuses your sign-in. **Sign-in saved** means the credentials are on disk; it is not a new connection confirmation. Signing in doesn’t grant write access.

Try: “Read the README and tell me the smallest way to check a change. Don’t edit anything.” Then follow [Work in a session](/chipolata/work/) when you’re ready to make a change.

For a first edit, try the `heading` check above in a practice project whose README does not already contain `# Project setup`. Ask Chipolata to add `# Setup` to `README.md`, run `heading` and stop after reporting the result. The check should fail. Then ask for `# Project setup` instead and confirm the check passes after the save. Review the diff, including any neighbouring files, before committing anything yourself.

Use `/session` to get the session ID and `/quit` to close it. To reopen it, use the same workspace, access and check options and add `--resume ID`. A different grant needs a new session. Use `NO_COLOR=1` to try the line-based display. If ⌘Enter queues a message instead of sending it now, see the [terminal modifier note](/chipolata/work/#find-what-you-need).

To upgrade, close Chipolata and run the installer again with `--upgrade` and the same prefix. Your sign-in and sessions are stored separately. `NO_COLOR=1` selects a line-based display.
