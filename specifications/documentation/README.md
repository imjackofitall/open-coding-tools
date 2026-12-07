---
title: Documentation site
summary: The site publishes the Open Coding Tools guides and examples. The specifications record what each component owns.
swipe: Documentation
type: overview
status: shipped
availability: The site sources and their build are in docs/.
order: 100
updated: "2026-12-05"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## What the site ==owns==

The site explains how to use jstack, Chipolata, pstack and example kitchens. Keep installation, tutorials and reader-facing examples in `docs/`. Put cross-component responsibilities and boundaries here, and link to the guides rather than maintaining a second tutorial.

## What a ==build== produces

Markdown is the editable source. The site provides reader-facing HTML, Markdown twins and a discovery listing for agents. It uses the shared design package for page layout, diagrams and the glossary. The site check covers the build and links and ensures the site does not load assets from the internet.

Start at the [site home](../../docs/index.md), then follow the [documentation build reference](../../docs/README.md) for commands.
