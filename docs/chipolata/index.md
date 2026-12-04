---
title: Chipolata
nav: Overview
summary: A terminal coding agent for Apple Silicon Macs. Choose what it can edit and which checks it can run.
order: 0
---

Chipolata reads, edits and checks code from your terminal. You choose which folders she can edit and which checks she can run. Reading files and making manual edits don’t require a model.

<figure class="terminal-example">
  <a href="/assets/chipolata/screenshots/launch.webp"><picture class="shot sk"><img src="/assets/chipolata/screenshots/launch.webp" width="1280" height="720" alt="Chipolata’s full startup pane with the sausage dog, composer and Ready status."></picture></a>
  <figcaption>A new session in read-only mode.</figcaption>
</figure>

1. [Get started](/chipolata/start/): install Chipolata, inspect a project and send a first task.
2. [Work in a session](/chipolata/work/): send a follow-up, review a diff and make a small edit.
3. [Control access and checks](/chipolata/access/): choose what Chipolata can write, what she can run and what a passing check means.
4. [Resume and inspect sessions](/chipolata/sessions/): pick up after an interruption without repeating saved edits.
5. [See how it works](/chipolata/how-it-works/): follow a tool call, see what uses tokens and where project guidance comes from.

When you use Chipolata standalone, she doesn’t run unattended, and you decide whether to commit. In an approved jstack station, she can work unattended as a cook and hand in a checked commit for review. The cook never pushes or lands it. See the [jstack orchestrator setup](/jstack/orchestrator/).

For contributors: [terminal design](/chipolata/terminal-design/) covers the colour tokens and components.
