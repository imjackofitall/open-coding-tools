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

<style>
  .play-pen-tree { --branch: 1rem; --guide: var(--ink-faint); padding: .7rem .9rem; border: 1px solid var(--ink); border-radius: .7rem; background: var(--paper); }
  .play-pen-tree ul { list-style: none; margin: 0; padding: 0; }
  .play-pen-tree li { position: relative; margin: 0; }
  .play-pen-tree li > ul { margin-inline-start: var(--branch); }
  .play-pen-tree li > ul > li::before, .play-pen-tree li > ul > li::after { content: ""; position: absolute; inset-inline-start: -.65rem; }
  .play-pen-tree li > ul > li::before { inset-block: 0; border-inline-start: 1px solid var(--guide); }
  .play-pen-tree li > ul > li:last-child::before { inset-block-end: auto; block-size: .95rem; }
  .play-pen-tree li > ul > li::after { inset-block-start: .95rem; inline-size: .5rem; border-block-start: 1px solid var(--guide); }
  .play-pen-tree .tree-row { --d: 0; display: grid; grid-template-columns: calc(17rem - var(--d) * var(--branch)) 4.75rem minmax(0, 1fr); gap: .75rem; align-items: baseline; padding: .3rem .15rem; font: .92rem/1.45 var(--body); }
  .play-pen-tree ul ul .tree-row { --d: 1; }
  .play-pen-tree ul ul ul .tree-row { --d: 2; }
  .play-pen-tree ul ul ul ul .tree-row { --d: 3; }
  .play-pen-tree ul ul ul ul ul .tree-row { --d: 4; }
  .play-pen-tree ul ul ul ul ul ul .tree-row { --d: 5; }
  .play-pen-tree ul ul ul ul ul ul ul .tree-row { --d: 6; }
  .play-pen-tree .tree-root { font: 800 1.15rem var(--display); }
  .play-pen-tree .tree-location { padding: .05rem 0; border: 1px solid var(--ink-faint); border-radius: .3rem; background: var(--paper-shade); font: 700 .68rem/1.4 var(--mono); letter-spacing: .04em; text-align: center; text-transform: uppercase; }
  .play-pen-tree .tree-location.title { border-color: var(--ink); background: var(--paper); }
  .play-pen-tree .tree-location.sidebar { background: color-mix(in srgb, var(--lilac) 55%, var(--paper)); }
  :is(.play-pen-tree, .tree-legend) .tree-location.terminal { border-color: var(--ink); background: var(--ink); color: var(--paper); }
  .play-pen-tree .tree-note { color: var(--ink-soft); }
  .tree-legend-box { margin: 0 0 .9rem; }
  .tree-legend-box summary { width: fit-content; cursor: pointer; color: var(--ink-soft); font-size: .9rem; font-weight: 700; }
  .tree-legend-box summary:hover { color: var(--ink); }
  .tree-legend-box[open] summary { margin-bottom: .6rem; }
  .tree-legend { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; margin: 0 0 .9rem; }
  .tree-legend > div { display: flex; align-items: baseline; gap: .55rem; }
  .tree-legend dt, .tree-legend dd { margin: 0; }
  .tree-legend dd { color: var(--ink-soft); font-size: .9rem; }
  .tree-legend .tree-location { display: inline-block; width: 4.75rem; padding: .05rem 0; border: 1px solid var(--ink-faint); border-radius: .3rem; background: var(--paper-shade); font: 700 .68rem/1.4 var(--mono); letter-spacing: .04em; text-align: center; text-transform: uppercase; }
  .tree-legend .tree-location.title { border-color: var(--ink); background: var(--paper); }
  .tree-legend .tree-location.sidebar { background: color-mix(in srgb, var(--lilac) 55%, var(--paper)); }
  @media (max-width: 760px) {
    .play-pen-tree { --branch: .8rem; padding-inline: .7rem; }
    .play-pen-tree .tree-row { grid-template-columns: minmax(0, 1fr) 4.75rem; gap: 0 .4rem; }
    .play-pen-tree .tree-note { grid-column: 1 / -1; }
  }
</style>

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
              <li><div class="tree-row"><strong><a href="#screen-04">Board</a></strong><small class="tree-location sidebar">Sidebar</small><span class="tree-note"><a href="#screen-04">Kanban</a>, <a href="#screen-05">List</a> and <a href="#screen-06">Dependency map</a>.</span></div></li>
              <li>
                <div class="tree-row"><strong>Cooks</strong><small class="tree-location sidebar">Sidebar</small></div>
                <ul role="list"><li>
                  <div class="tree-row"><strong>STU-20-S1</strong><small class="tree-location sidebar">Sidebar</small></div>
                  <ul role="list">
                    <li><div class="tree-row"><strong><a href="#screen-08">Overview</a></strong><small class="tree-location sidebar">Sidebar</small></div></li>
                    <li><div class="tree-row"><strong><a href="#screen-09">Chat</a></strong><small class="tree-location terminal">Terminal</small></div></li>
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

- **Chipwarden** has Overview and Chat. They cover every kitchen.
- A **kitchen** has Overview, Chat, Board and Cooks. The green dot marks a running kitchen, and the chevron marks the open one.
- A **cook** row names its slice and says whether it is working or parked. Opening a cook shows its Overview and Chat.
- The highlight marks the screen you are on.


```prototype
src: prototypes/sidebar.html
title: Play Pen sidebar
```


## Screen ==prototypes==

### Chipwarden ==Overview==

<style>
  .dp-shot-main.overview-pane { grid-template-rows: repeat(3, auto) 1fr; }
  .dp-shot-main.project-overview { grid-template-rows: repeat(3, auto) 1fr; }
  .kitchen-plans { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .8rem; align-items: stretch; }
  .kitchen-plan { align-content: start; }
  .kitchen-plan { display: grid; gap: .6rem; padding: .8rem; border: 1px solid var(--shot-edge); border-radius: .65rem; background: var(--paper); }
  .kitchen-plan header { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
  .kitchen-plan .chef-line { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: .1rem .5rem; padding-inline: .35rem; }
  .kitchen-plan .chef-line .cook-side { display: contents; }
  .kitchen-plan .chef-line .crew-state { grid-row: 1; justify-self: start; box-sizing: border-box; height: 1.2625rem; padding-block: 0; }
  .kitchen-plan .chef-line .agent { grid-row: 1; grid-column: 2; justify-self: end; }
  .kitchen-plan .chef-line small { grid-row: 2; grid-column: 2; justify-self: end; }
  .kitchen-plan .cooks { display: grid; gap: .1rem; margin: 0; padding: .45rem 0; border-block: 1px dashed var(--shot-edge); list-style: none; }
  .kitchen-plan .cooks li { display: grid; grid-template-columns: .9rem minmax(0, 1fr) auto; align-items: center; gap: .55rem; margin: 0; padding: .3rem .35rem; border-radius: .4rem; }
  .kitchen-plan .cooks li > i { width: .9rem; height: .6rem; border: 1px solid var(--ink-faint); border-radius: 2px; }
  .kitchen-plan .cook-text { display: grid; min-width: 0; }
  .kitchen-plan .cook-card { overflow: hidden; font-size: .82rem; text-overflow: ellipsis; white-space: nowrap; }
  .kitchen-plan .cook-card b { font: 700 .72rem var(--mono); }
  .kitchen-plan .cook-meta { overflow: hidden; color: var(--ink-soft); font: .7rem var(--mono); text-overflow: ellipsis; white-space: nowrap; }
  .kitchen-plan .cooks li.parked .cook-card { color: var(--ink-soft); }
  .kitchen-plan .cook-side { display: grid; justify-items: end; gap: .1rem; }
  .kitchen-plan .cook-side small { color: var(--ink-soft); font-size: .7rem; white-space: nowrap; }
  .kitchen-plan .cook-side .agent { transform: scale(.85); transform-origin: right center; }
  :is(.kitchen-plan .cooks li, .kitchen-plan .menus) i.doing, .kitchen-plan .cooks li > i.doing { background: var(--apricot); }
  :is(.kitchen-plan .cooks li) > i.done { background: var(--mint); }
  :is(.kitchen-plan .cooks li) > i.review { background: var(--lilac); }
  :is(.kitchen-plan .cooks li) > i.ready { background: var(--sky); }
  :is(.kitchen-plan .card-strip, .dp-shot-main .legend) i.held { box-shadow: inset 0 0 0 1.5px var(--ink); }
  .kitchen-plan .cooks li.tied { background: color-mix(in srgb, var(--lilac) 45%, transparent); }
  .kitchen-plan .card-strip i.tied { outline: 2px solid var(--lilac); outline-offset: 1px; }
  .crew-state { display: inline-flex; align-items: center; padding: .05rem .55rem; border: 1.5px solid var(--ink); border-radius: 999px; background: var(--paper); color: var(--ink); font-size: .74rem; font-weight: 700; white-space: nowrap; }
  .crew-state.running { background: var(--mint); }
  .crew-state.paused { background: var(--lemon); }
  .crew-state.stopping { background: var(--apricot); }
  .crew-state.shut-down { background: var(--paper-shade); }
  .crew-state.not-started { border-style: dashed; }
  .crew-state.unknown { background: var(--rose); }
  .kitchen-plan :is(li, p) { max-width: none; }
  .kitchen-plan .menus { display: grid; gap: .3rem; margin: 0; padding: 0; list-style: none; }
  .kitchen-plan .menus li { display: grid; grid-template-columns: 3.4rem minmax(0, 1.3fr) minmax(7.6rem, 1fr) 2.2rem; align-items: center; gap: .5rem; margin: 0; color: var(--ink-soft); font-size: .8rem; }
  .kitchen-plan .menus li.busy { color: var(--ink); }
  .kitchen-plan .menu-key { font: 700 .7rem var(--mono); }
  .kitchen-plan .menu-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kitchen-plan .menu-name small { margin-inline-start: .35rem; color: var(--ink-soft); }
  .kitchen-plan .menu-count { font-variant-numeric: tabular-nums; text-align: end; }
  .kitchen-plan .card-strip { display: flex; gap: 2px; height: .7rem; }
  .kitchen-plan .card-strip:empty { border: 1px dashed var(--ink-faint); border-radius: 2px; }
  .kitchen-plan .menus .card-strip i { flex: 1 1 0; }
  :is(.kitchen-plan .card-strip, .dp-shot-main .legend) i { flex: 1; min-width: 3px; border: 1px solid var(--ink-faint); border-radius: 2px; background: transparent; }
  :is(.kitchen-plan .card-strip, .dp-shot-main .legend) i.done { background: var(--mint); }
  :is(.kitchen-plan .card-strip, .dp-shot-main .legend) i.review { background: var(--lilac); }
  :is(.kitchen-plan .card-strip, .dp-shot-main .legend) i.doing { background: var(--apricot); }
  :is(.kitchen-plan .card-strip, .dp-shot-main .legend) i.ready { background: var(--sky); }
  :is(.kitchen-plan .card-strip, .dp-shot-main .legend) i.missing { border: 1px dashed #a52b47; background: color-mix(in srgb, var(--rose) 45%, transparent); }
  .dp-shot-main .legend { display: flex; flex-wrap: wrap; gap: .3rem .9rem; color: var(--ink-soft); font-size: .75rem; }
  .dp-shot-main .legend span { display: inline-flex; align-items: center; gap: .3rem; }
  .dp-shot-main .legend i { display: inline-block; flex: none; width: .9rem; height: .6rem; }
  .dp-shot-main .legend i.no-cards { border-style: dashed; }
  .dev-toggle { --w: 2.75rem; --h: 1.5rem; --gap: 3px; appearance: none; display: inline-flex; flex: none; align-items: center; width: var(--w); height: var(--h); min-height: 0; margin: 0; padding: 0 var(--gap); border: 1px solid var(--ink); border-radius: 999px; background: var(--paper-shade); cursor: pointer; }
  .dev-toggle span { width: calc(var(--h) - 2px - 2 * var(--gap)); height: calc(var(--h) - 2px - 2 * var(--gap)); border: 1px solid var(--ink); border-radius: 50%; background: var(--paper); transition: transform .15s; }
  .dev-toggle[aria-checked="true"] { background: var(--mint); }
  .dev-toggle[aria-checked="true"] span { transform: translateX(calc(var(--w) - var(--h))); }
  .dev-toggle:focus-visible { outline: 2px dashed var(--ink); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .dev-toggle span { transition: none; } }
  #screen-01 .kitchen-plan:has([role="switch"][aria-checked="false"]) .menus { opacity: .4; }
  @media (max-width: 1180px) { .kitchen-plans { grid-template-columns: minmax(0, 1fr); } }
  @media (max-width: 760px) {
    .kitchen-plan .menus li { grid-template-columns: 3.4rem minmax(0, 1fr) 2.2rem; }
    .kitchen-plan .menus .card-strip { grid-column: 1 / -1; grid-row: 2; }
  }
</style>
<style>
  .annot-dim { opacity: .5; }
  .annot { position: absolute; top: 0; left: 0; z-index: 20; overflow: visible; pointer-events: none; }
  .annot rect, .annot path { fill: none; stroke: var(--lilac); stroke-width: 2; }
  .annot rect { stroke-dasharray: 4 3; }
  .annot circle { fill: var(--lilac); }
  :root[data-scheme] .sk.table tbody tr.annot-on td { background: color-mix(in srgb, var(--lilac) 45%, transparent); }
</style>
<style>
  .annotated { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: stretch; gap: 2rem; width: min(84rem, calc(100vw - 3rem)); margin-block: 1.5rem 1.75rem; margin-inline: calc((100% - min(84rem, calc(100vw - 3rem))) / 2); }
  .annotated { width: auto; margin-inline: 0; grid-template-columns: minmax(0, 1fr); }
  .annotated-card { --shot-edge: var(--ink-faint); display: grid; }
  :root[data-scheme] .annotated .sk.table { margin: 0; }
  @media (max-width: 1000px) {
    .annotated { grid-template-columns: minmax(0, 1fr); width: auto; margin-inline: 0; }
  }
</style>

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
        <ol class="cooks"><li data-card="STU-13" class="working"><i class="doing" aria-hidden="true"></i><span class="cook-text"><span class="cook-card"><b>STU-13</b> Give playable controls a context menu</span><span class="cook-meta">STU-13-S1</span></span><span class="cook-side"><span class="agent" title="anthropic/claude-sonnet-5-5, medium effort"><span class="agent-seg"><img class="agent-mascot" src="prototypes/mascot-claude.svg" alt="" width="16" height="16"></span><span class="agent-seg agent-model">Sonnet 5.5</span><span class="agent-seg agent-effort">Medium</span></span><small>Working · 2 min ago</small></span></li></ol>
        <ol class="menus"><li class="busy"><span class="menu-key">None</span><span class="menu-name">On no menu<small>Off the plan</small></span><span class="card-strip" aria-hidden="true"><i class="doing" data-card="REL-7" title="REL-7 · Doing · Find whether fast program changes still crash Cubase on Windows"></i></span><span class="menu-count">1</span></li><li class="busy"><span class="menu-key">MRF002</span><span class="menu-name">Pick, type and edit values on the faceplate<small>In progress</small></span><span class="card-strip" aria-hidden="true"><i class="done" data-card="STU-10" title="STU-10 · Done · Choose a parameter value from a dropdown"></i><i class="done" data-card="STU-11" title="STU-11 · Done · Show any compatible collection in a faceplate list"></i><i class="review" data-card="STU-12" title="STU-12 · Review · Put an editable text field anywhere on a faceplate"></i><i class="doing held" data-card="STU-13" title="STU-13 · Doing · Give playable controls a context menu · STU-13-S1"></i><i class="doing" data-card="STU-15" title="STU-15 · Doing · Enter exact values on continuous controls"></i><i class="ready" data-card="STU-14" title="STU-14 · Ready · Edit a sequence of values with one control"></i></span><span class="menu-count">2/6</span></li></ol>
      </div></div>
<div>

| Part | What it shows |
|---|---|
| **Kitchen name** | The kitchen. Select it to open the kitchen's Overview. |
| **Switch** | Whether the kitchen is in active development. Only you switch it. Off pauses the kitchen. On starts it again. A kitchen that is switched off keeps its map, dimmed. |
| **State badge** | The state of Chiperus, not of the kitchen's cards. Its states are listed under Chiperus states below. |
| **Working and parked** | The model Chiperus runs, then how many cooks are working and how many are parked. A working cook has sent a heartbeat in the last 10 minutes; a quiet one is still running without one. A parked cook has been stopped by its executive chef and still holds its card and station. |
| **Cooks** | Each cook in the kitchen: the card it holds, the slice it works, when it last sent a heartbeat, and the model it runs. A cook and its station are named after the slice. Every Doing card has a cook and a station. |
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
- **A card shows its state and who has it.** Below the title come its menu, anything it is blocked by, and its checks. A card being worked shows each slice's cook as the model's mascot and the slice name.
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

- This is the Chipolata terminal for this cook. Messages go to this cook only.



[Open Coding Tools architecture](../architecture/README.md)
