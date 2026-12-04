---
title: How Chipolata works
nav: How it works
summary: See how a model turn reaches your files, what Chipolata sends back and which project instructions apply.
order: 45
---

## From prompt to checked change

```mermaid
sequenceDiagram
  accTitle: From prompt to checked change
  accDescr: The model requests a tool. Chipolata checks the launch grant and validates the request. If accepted, the tool runs locally. If refused, the model gets a reason, any evidence and a next step it can use to correct its request.
  participant U as You
  participant M as Model
  participant C as Chipolata
  participant W as Workspace
  U->>M: Task
  M->>C: Request a tool
  alt Allowed by the grant and tool rules
    C->>W: Read, save or run a check
    W-->>C: Local result
    C-->>M: Tool result
  else Refused
    C-->>M: Reason, evidence, next step
    M->>C: Retry if still in scope
  end
  M-->>U: Reply with the outcome
```

You set write paths and authorised checks at launch. The model can request those tools, not shell commands of its own. The preview uses Codex with a ChatGPT subscription. [Access and checks](/chipolata/access/) shows the grant and what Chipolata refuses.

## What goes into context

```mermaid
flowchart TD
  accTitle: What Chipolata sends to the model
  accDescr: Source becomes selected lines, tagged for editing. Commands become a short result with a reference to any saved log. Recent conversation is bounded.
  source[Workspace files] --> lines[Matching lines or grouped ranges]
  lines --> anchors[Snapshot tag and line anchors]
  check[Authorised check] --> result[Status and short output preview]
  result -.-> log[Read more by log ID]
  history[Conversation] --> recent[Bounded recent history]
  anchors --> model[Model context]
  result --> model
  recent --> model
```

The model can search for literal matches instead of opening every file. It can request separate ranges at one file snapshot and edit those ranges without resending unchanged lines between them. Longer check output can stay local and be read in slices by log ID. A snapshot tag identifies the file version; an anchor identifies a line in it.

### What the benchmark measured

| Verified task | Bounded tools | Compact tools | Fewer tokens |
|---|---:|---:|---:|
| Search | 23,237 | 18,029 | 22.4% |
| Edit | 61,548 | 45,756 | 25.7% |

Provider-reported tokens from the [benchmark at revision `c7592fdbe3`](https://github.com/imjackofitall/open-coding-tools/blob/c7592fdbe3/chipolata/benchmark.ts), one live pair per task, same observed model and settings within each pair. These are not quota or billing figures and do not predict savings on other tasks. The scripted offline benchmark counts tool payload **bytes**, not model tokens. Use `--metrics ID` to inspect your own session.

## Where project guidance comes from

```mermaid
flowchart TD
  accTitle: How Chipolata loads project rules and skills
  accDescr: Root AGENTS.md applies at turn start. Nested AGENTS.md files apply when a tool first targets their subtree. Chipolata lists project skill names and descriptions, then loads only requested skill bodies. None of this changes the write or check grant.
  root[Project root] --> agents[AGENTS.md]
  root --> src[src/]
  root --> skills[.agents/skills/docs/]
  src --> nested[AGENTS.md]
  skills --> skill[SKILL.md]
  agents --> start[Start of turn]
  nested --> scoped[First tool request under src/]
  skill --> demand[Body loaded on request]
```

For `src/example.ts`, Chipolata reads applicable rules from the root down to `src/`. When it finds new nested rules, it returns them before releasing file content or making the change. The model can then retry. Skills under `.agents/skills/` list a name and description first; the model requests a body when relevant. `/rules PATH` and `/skills` show what Chipolata can see.

Rules and skills are project content, not permission. They cannot change the [launch grant](/chipolata/access/). To see what carries into a later turn or session, see [Sessions and jobs](/chipolata/sessions/#what-survives-a-restart).
