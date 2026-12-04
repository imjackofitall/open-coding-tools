---
title: Chipolata
nav: Overview
summary: A local terminal coding assistant for Apple Silicon Macs. Read a project with Codex, then grant only the edits and checks you want it to make.
order: 0
---

Chipolata is an interactive preview. You can use it without a [jstack kitchen](/jstack/). It starts read-only. Chat uses your ChatGPT subscription; local inspection and manual edits don’t need sign-in.

<figure class="terminal-example">
  <a href="/assets/chipolata/screenshots/launch.webp"><picture class="shot sk"><img src="/assets/chipolata/screenshots/launch.webp" width="2024" height="384" alt="Chipolata’s first screen in Nodeterm, with the sausage dog mascot beside the saved sign-in status."></picture></a>
  <figcaption>A new pane can see a saved sign-in before the model connects.</figcaption>
</figure>

1. [Get started](/chipolata/start/): install Chipolata, inspect a project and send a first task.
2. [Work in a session](/chipolata/work/): send a follow-up, review a diff and make a small edit.
3. [Control access and checks](/chipolata/access/): choose what Chipolata can write, what she can run and what a passing check means.
4. [Resume and inspect sessions](/chipolata/sessions/): pick up after an interruption without repeating saved edits.
5. [See how it works](/chipolata/how-it-works/): follow a tool call, see what uses tokens and where project guidance comes from.

The preview is for a person at the terminal. Unattended runs need a quota signal the pinned Codex release does not provide, so they stop before model work. A completed task does not commit or push your changes.

For contributors: [terminal design](/chipolata/terminal-design/) covers the colour tokens and components.
