---
title: Screens
summary: The view tree, a working prototype of every screen, and the reason for the content on each one.
swipe: screens
type: screens
status: proposed
updated: "2026-12-07"
order: 22
related:
  - ../architecture/README.md
---

## The ==prototype==

The whole app with sample data. Choose a window size, and use the sidebar to move between screens.

```prototype
src: prototypes/app.html
title: Play Pen
```

## View ==tree==


<details class="tree-legend-box"><summary>Legend</summary>
<dl class="tree-legend">
  <div><dt><small class="tree-location title">Title</small></dt><dd>The app's name, at the top of the window.</dd></div>
  <div><dt><small class="tree-location sidebar">Sidebar</small></dt><dd>A row in the sidebar, always on screen.</dd></div>
  <div><dt><small class="tree-location screen">Screen</small></dt><dd>Fills the main area to the right of the sidebar.</dd></div>
  <div><dt><small class="tree-location terminal">Terminal</small></dt><dd>An agent's own app in a pane. Chipwarden, Chiperus or a Chipolata wraps the model with its commands, keys and tools. It is not a shell.</dd></div>
</dl>
</details>

<section class="play-pen-tree" id="view-tree-diagram" aria-label="Play Pen navigation arranged as a file tree">
  <ul role="list"><li>
    <div class="tree-row"><strong>Play Pen</strong><small class="tree-location title">Title</small></div>
    <ul role="list">
      <li>
        <div class="tree-row"><strong>Chipwarden</strong><small class="tree-location sidebar">Sidebar</small></div>
        <ul role="list">
          <li><div class="tree-row"><strong><a href="#screen-01">Overview</a></strong><small class="tree-location sidebar">Sidebar</small></div></li>
          <li><div class="tree-row"><strong><a href="#screen-02">Chat</a></strong><small class="tree-location terminal">Terminal</small></div></li>
        </ul>
      </li>
      <li>
        <div class="tree-row"><strong>Kitchens</strong><small class="tree-location sidebar">Sidebar</small></div>
        <ul role="list">
          <li>
            <div class="tree-row"><strong>Plugin Studio</strong><small class="tree-location sidebar">Sidebar</small></div>
            <ul role="list">
              <li><div class="tree-row"><strong><a href="#screen-03">Overview</a></strong><small class="tree-location sidebar">Sidebar</small></div></li>
              <li><div class="tree-row"><strong><a href="#screen-07">Chat</a></strong><small class="tree-location terminal">Terminal</small></div></li>
              <li><div class="tree-row"><strong><a href="#screen-04">Board</a></strong><small class="tree-location sidebar">Sidebar</small><span class="tree-note"><a href="#screen-04">Kanban</a>, <a href="#screen-05">List</a> and <a href="#screen-06">Dependency map</a>. Any card opens as an issue, with its properties beside it.</span></div></li>
              <li>
                <div class="tree-row"><strong>Cooks</strong><small class="tree-location sidebar">Sidebar</small></div>
                <ul role="list"><li>
                  <div class="tree-row"><strong>Each cook, such as STU-20-S1</strong><small class="tree-location sidebar">Sidebar</small></div>
                  <ul role="list">
                    <li><div class="tree-row"><strong><a href="#screen-c-stu-20-s1-o">Overview</a></strong><small class="tree-location sidebar">Sidebar</small></div></li>
                    <li><div class="tree-row"><strong><a href="#screen-c-stu-20-s1-c">Chat</a></strong><small class="tree-location terminal">Terminal</small></div></li>
                  </ul>
                </li></ul>
              </li>
            </ul>
          </li>
          <li><div class="tree-row"><strong>Open Coding Tools</strong><small class="tree-location sidebar">Sidebar</small></div></li>
        </ul>
      </li>
    </ul>
  </li></ul>
</section>

## Sidebar ==prototype==

- The app's logo, beside "Play Pen", is Chip's round badge.
- **Chipwarden** has Overview and Chat. They cover every kitchen. Its Chat row shows Chipwarden's mascot.
- A **kitchen** has Overview, Chat, Board and Cooks. The green dot marks a running kitchen, and the chevron marks the open one. Its Chat row shows Chiperus's mascot.
- **Cooks** are compact cards grouped by menu. A smaller title sits beside the cook's own avatar, with the card ID and slice below it. The model and effort badge stays beside the status. Cooks without a menu sit under **No menu**. The card body opens the cook's pane.
- The highlight marks the screen you are on.


```prototype
src: prototypes/sidebar.html
title: Play Pen sidebar navigation
```

### Stop and ==clear a cook==

- A running cook has a red square in the top right, with no frame or label. Its accessible name is **Stop cook**. It asks the owner of the cook to stop it and leaves the card in the sidebar. While it stops, the control is disabled and the status says **Stopping**. For a managed cook, wait for jstack to confirm the stop rather than assuming the pane's exit means the station is safe. If the stop fails, show why and leave the cook visible.
- Once the cook has exited, show its final status and replace the square in the same spot with a plain **×**, named **Close stopped cook**. The × asks **Clear this stopped cook?** with exactly two choices: **Keep cook** and **Clear cook**. **Keep cook** has focus first, and Escape does the same thing.
- **Clear cook** removes only the exited pane from the sidebar. It does not archive the card, delete its station or discard edits or records.

```prototype
src: prototypes/cook-card-controls.html
title: Compact cook card with stop and clear
sizes:
  - { name: Wide, width: 740, height: 460 }
  - { name: Narrow, width: 320, height: 460 }
```


## Screen ==prototypes==

### Chipwarden ==Overview==


```prototype
src: prototypes/overview.html
title: Chipwarden Overview
```

<script>
  // Listen on the page, not each card, so a card added later in the page works too.
  document.addEventListener('click', e => {
    const toggle = e.target.closest('.kitchen-plan [role="switch"]');
    if (!toggle) return;
    const on = toggle.getAttribute('aria-checked') !== 'true', label = on ? 'Running' : 'Paused';
    toggle.setAttribute('aria-checked', String(on));
    const badge = toggle.closest('.kitchen-plan').querySelector('.crew-state');
    badge.className = `crew-state ${label.toLowerCase()}`;
    badge.textContent = label;
    badge.title = `Chiperus: ${label}`;
  });
  // Hovering a cook or a strip segment lights every part of the same card within its kitchen card.
  const tie = (e, on) => {
    const el = e.target.closest('.kitchen-plan [data-card]');
    if (!el) return;
    for (const x of el.closest('.kitchen-plan').querySelectorAll(`[data-card="${el.dataset.card}"]`)) x.classList.toggle('tied', on);
  };
  document.addEventListener('mouseover', e => tie(e, true));
  document.addEventListener('mouseout', e => tie(e, false));
</script>
<script>
  addEventListener('DOMContentLoaded', () => {
    const copy = document.querySelector('#card-copy');
    // The table beside the card copy, not the first "Part" table on the page: the specifications preview bundles many pages.
    const table = copy?.closest('.annotated')?.querySelector('table');
    if (!copy || !table) return;
    // [table row, what to match under the pointer, what to box when the row is hovered]. Most specific first.
    const parts = [
      ['Card strip', '.card-strip', '.menus li:nth-child(2) .card-strip'],
      ['On no menu', '.menus li:first-child', '.menus li:first-child'],
      ['Menu row', '.menus li', '.menus li:nth-child(2)'],
      ['Switch', '.dev-toggle', '.dev-toggle'],
      ['State badge', '.crew-state', '.crew-state'],
      ['Working and parked', '.chef-line small', '.chef-line small'],
      ['Cooks', '.cooks li', '.cooks li'],
      ['Kitchen name', 'header strong', 'header strong'],
    ];
    const rows = Object.fromEntries([...table.querySelectorAll('tbody tr')].map(r => [r.cells[0].textContent.trim(), r]));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('annot');
    document.body.append(svg);
    let shown = null;
    const box = el => { const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; };
    const clear = () => {
      svg.replaceChildren();
      shown = null;
      for (const n of document.querySelectorAll('.annot-on, .annot-dim')) n.classList.remove('annot-on', 'annot-dim');
    };
    const show = (row, target) => {
      if (shown === target) return;
      clear();
      shown = target;
      const a = box(row), t = box(target), g = box(table).x - 16, y1 = a.y + a.h / 2, x2 = t.x + t.w / 2, y2 = t.y + t.h + 4;
      svg.setAttribute('width', document.documentElement.scrollWidth);
      svg.setAttribute('height', document.documentElement.scrollHeight);
      svg.innerHTML = `<rect x="${t.x - 4}" y="${t.y - 4}" width="${t.w + 8}" height="${t.h + 8}" rx="6"/><path d="M${a.x} ${y1}H${g}V${y2 + 10}H${x2}V${y2}"/><circle cx="${a.x}" cy="${y1}" r="3"/>`;
      row.classList.add('annot-on');
      const path = new Set([row, target].flatMap(el => { const up = []; for (let n = el; n && n !== document.body; n = n.parentElement) up.push(n); return up; }));
      for (const n of path) for (const sib of n.parentElement.children) if (!path.has(sib) && sib !== svg) sib.classList.add('annot-dim');
    };
    for (const [key, , fallback] of parts) {
      const row = rows[key], target = copy.querySelector(fallback);
      if (!row || !target) continue;
      row.tabIndex = 0;
      row.addEventListener('mouseenter', () => show(row, target));
      row.addEventListener('focus', () => show(row, target));
      row.addEventListener('mouseleave', clear);
      row.addEventListener('blur', clear);
    }
    copy.addEventListener('mouseover', e => {
      for (const [key, match] of parts) {
        const el = e.target.closest(match);
        if (el && copy.contains(el) && rows[key]) return show(rows[key], el);
      }
      clear();
    });
    copy.addEventListener('mouseleave', clear);
  });
</script>

Play Pen opens on the Overview. It answers one question for each kitchen: is the executive chef, Chiperus, working to the kitchen's plan? Each kitchen has one card. The card's header names the kitchen and holds its switch. The map below shows the plan.

#### Reading a kitchen ==card==

<div class="annotated">
<div class="annotated-card" id="card-copy"><div class="kitchen-plan">
        <header><strong>Plugin Studio</strong><button class="dev-toggle" type="button" role="switch" aria-checked="true" aria-label="Plugin Studio: active development"><span></span></button></header>
        <div class="chef-line"><span class="crew-state running" title="Chiperus: Running">Running</span><span class="cook-side"><span class="agent" title="openai-codex/gpt-6.2-sol, high effort"><span class="agent-seg"><img class="agent-mascot" src="prototypes/mascot-codex.svg" alt="" width="16" height="16"></span><span class="agent-seg agent-model">6.2 Sol</span><span class="agent-seg agent-effort">High</span></span><small>1 working · 0 parked</small></span></div>
        <ol class="cooks"><li data-card="STU-13" class="working"><i class="doing" aria-hidden="true"></i><span class="cook-text"><span class="cook-card"><b>STU-13</b> Give playable controls a context menu</span><span class="cook-meta">STU-13-S1</span></span><span class="cook-side"><span class="agent" title="anthropic/claude-sonnet-5-5, medium effort"><span class="agent-seg"><img class="agent-mascot" src="prototypes/mascot-claude.svg" alt="" width="16" height="16"></span><span class="agent-seg agent-model">Sonnet 5.5</span><span class="agent-seg agent-effort">Medium</span></span><small class="status working"><i aria-hidden="true"></i>Writing the menu test · 2 min</small></span></li></ol>
        <ol class="menus"><li class="busy"><span class="menu-key">None</span><span class="menu-name">On no menu<small>Off the plan</small></span><span class="card-strip" aria-hidden="true"><i class="doing" data-card="REL-7" title="REL-7 · Doing · Find whether fast program changes still crash Cubase on Windows"></i></span><span class="menu-count">1</span></li><li class="busy"><span class="menu-key">MRF002</span><span class="menu-name">Pick, type and edit values on the faceplate<small>In progress</small></span><span class="card-strip" aria-hidden="true"><i class="done" data-card="STU-10" title="STU-10 · Done · Choose a parameter value from a dropdown"></i><i class="done" data-card="STU-11" title="STU-11 · Done · Show any compatible collection in a faceplate list"></i><i class="review" data-card="STU-12" title="STU-12 · Review · Put an editable text field anywhere on a faceplate"></i><i class="doing held" data-card="STU-13" title="STU-13 · Doing · Give playable controls a context menu · STU-13-S1"></i><i class="doing" data-card="STU-15" title="STU-15 · Doing · Enter exact values on continuous controls"></i><i class="ready" data-card="STU-14" title="STU-14 · Ready · Edit a sequence of values with one control"></i></span><span class="menu-count">2/6</span></li></ol>
      </div></div>
<div>

| Part | What it shows |
|---|---|
| **Kitchen name** | The kitchen. Select it to open the kitchen's Overview. |
| **Switch** | Whether the kitchen is in active development. Only you switch it. Off pauses the kitchen. On starts it again. A kitchen that is switched off keeps its map, dimmed. |
| **State badge** | The state of Chiperus, not of the kitchen's cards. Its states are listed under Chiperus states below. |
| **Working and parked** | The model Chiperus runs, then how many cooks are working and how many are parked. A working cook has sent a heartbeat in the last 10 minutes; a quiet one is still running without one. A parked cook has been stopped by its executive chef and still holds its card and station. |
| **Cooks** | Each cook in the kitchen: the card it holds, the slice it works, its status, and the model it runs. The status is a glyph for the state, then the step in plain words and how long since its last heartbeat, such as "Running the build · 5 min" or "Parked by Chiperus · 2 h". A bare state word never stands alone. A cook and its station are named after the slice. Every Doing card has a cook and a station. |
| **Menu row** | One menu from the kitchen's plan: its key, title and status, a strip of its cards, and how many of them are done. |
| **Card strip** | One segment per card on the menu, in menu order, coloured by the card's state. A segment with a dark ring is held by a cook. Every strip is the same width, so read a menu's size from its count, not its segments. |
| **On no menu** | Cards in Ready, Doing or Review that belong to no menu. This is work happening outside the plan. The row appears only when there is such work. |

</div>
</div>

Menus with work in Ready, Doing or Review come first and are drawn darker. The rest follow in key order.

Two segment styles mark problems in the records rather than progress. **Missing card** means the menu lists a card that the kitchen's records do not have. **No cards** means the menu lists no cards at all.

#### Chiperus ==states==

The badge shows one of six states. Paused is set when you switch a kitchen off. Play Pen reports the other five from the Chiperus process, as defined in Play Pen's process lifecycle.

| Badge | Chiperus is |
|---|---|
| <span class="crew-state running">Running</span> | Verified live and working the plan. |
| <span class="crew-state paused">Paused</span> | Holding its work because you switched the kitchen off. |
| <span class="crew-state stopping">Stopping</span> | Asked to shut down. Play Pen has not yet confirmed the process is gone. |
| <span class="crew-state shut-down">Shut down</span> | Confirmed gone. |
| <span class="crew-state not-started">Not started</span> | Not running, because its launch was refused or failed. Play Pen has proof no process was created. |
| <span class="crew-state unknown">Unknown</span> | In a state Play Pen cannot establish. It may still be alive, so Play Pen holds its place. |


### Chipwarden ==Chat==


```prototype
src: prototypes/chipwarden-chat.html
title: Chipwarden Chat
```

- **You talk to Chipwarden about kitchens.** Ask how one is going, or tell it what matters most. Questions about one card or one cook go to that kitchen's Chiperus.
- **Chipwarden's job is to get the plans done.** It never pauses a kitchen; only you do, with the switch. It keeps work moving by telling each kitchen's Chiperus what to do next.

### Kitchen ==Overview==

```prototype
src: prototypes/kitchen-overview.html
title: Kitchen Overview
```

### Board · ==Kanban==


```prototype
src: prototypes/kanban.html
title: Board · Kanban
```

- **The lanes are jstack's own.** The [existing Board lanes](../../jstack/dashboard/modules/board/README.md#what-it-shows) show progress at a glance. Each lane shows its count, and an empty lane says so.
- **The colour bar marks the kind of work item.** Orange is a menu and green is a card. A menu sits in Ideas until its first card starts, in Doing while its cards are underway, and in Done when every card is done.
- **A card says what it is for, how urgent it is, and who has it.** Its priority is a coloured badge beside its ID, as in Linear or Jira: P0 Urgent in red, P1 High in orange, P2 Medium in yellow and P3 Low in grey; with none, a faint dashed mark. Click the badge to choose Urgent, High, Medium, Low or No priority. The ID, badge and state share one line, with More at the end of the title. Under the title come up to two lines of its description, one in Compact, then its menu, anything it is blocked by, and its checks. A card being worked shows each slice's cook as the model's mascot and the slice name; otherwise the face names who has it, and never its area.
- **Phone shows one lane at a time.** The lane selector names the current lane, so the window never scrolls sideways.

### Board · ==List==

```prototype
src: prototypes/list.html
title: Board · List
```

- **List shows the work item hierarchy.** Each menu is a row, with its cards indented under it and each card's slices under that. Cards on no menu sit in their own group at the end.
- **A row carries what a tile does.** The coloured edge marks the kind of item: orange for a menu, green for a card, blue for a slice. A slice row shows its cook's mascot and whether it is working.

### Board · Dependency ==map==

```prototype
src: prototypes/dependency-map.html
title: Board · Dependency map
```


- Every card in the plan appears in its menu's row. Done shows or hides finished cards.
- Arrows come from each card's `dependsOn` list and can cross menus. Sharing a menu does not link cards.
- Rows are menus. A card sits one column to the right of the last card it depends on.
- **Plan** narrows the map to one menu and every card linked to it. Select a card to highlight what it depends on and what depends on it.
- STU-40 is listed as a dependency but does not exist, so it shows as a dashed red card under Not found.

### Board · Opened ==card==

```prototype
src: prototypes/card.html
title: Board · Opened card
```

- **An opened card is laid out as Jira's and Linear's issue views are.** The header holds the ID, the priority badge in its colour with its word, the state, and the title. These are this kitchen's real UD-15 and UD-12.
- **The main column is the work.** The description is shown, not folded: Problem, Outcome and Scope under their own small headings, never the line that proposes a priority or the card's own list of slices. Then **Done when**: each check on one line, its requirement a chip, its state, and how it is checked with its evidence in words. Then the slices, each with who works it by name, and History.
- **The details sit beside it:** state, priority, who has it, what blocks it and how many checks pass are always there. Menu, size, owner, area, created and updated wait under **Show more**, and a field with no value is left out. The priority badge opens the priority picker; the size's reasoning is in its hover.
- **Depth is one named click away, never two.** **Show evidence and command** opens a check's evidence and command in place, and **Show history** opens every event.
- **A narrow pane, under 900 px, puts the details under the title.** The pane never scrolls sideways.

### Kitchen ==Chat==

```prototype
src: prototypes/kitchen-chat.html
title: Kitchen Chat
```

- You talk to the kitchen's executive chef, Chiperus. Ask about the plan, the cards and the cooks in this kitchen.

### Cook ==Overview==

```prototype
src: prototypes/cook-overview.html
title: Cook Overview
```

- A cook is one Chipolata working one slice in its own station. The station is named after the slice.
- The left column is the slice's own brief and what the cook has done. The right column is where the work sits and what it uses.

### Cook ==Chat==

```prototype
src: prototypes/cook-chat.html
title: Cook Chat
```

- This is the Chipolata terminal for this cook: what it reads, edits and runs, and where it is now. A managed cook has no composer; directions reach it through Chiperus.
- Every cook in the sidebar opens to its own Overview and Chat. Opening one puts its Overview and Chat rows under it.



[Open Coding Tools architecture](../architecture/README.md)
