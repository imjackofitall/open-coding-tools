// The page's behaviour: the Appearance menu (scheme and mode), the phone menu, and the
// "On this page" marker that follows the reader.
addEventListener("DOMContentLoaded", () => {
  const root = document.documentElement;
  const store = root.dataset.store || "design";
  const save = (key, value) => {
    try { value ? localStorage.setItem(`${store}.${key}`, value) : localStorage.removeItem(`${store}.${key}`); } catch {}
  };
  const sketchbookOnly = () => {
    for (const link of document.querySelectorAll(".sketchbook-only")) {
      link.media = root.dataset.scheme === "sketchbook" ? "all" : "not all";
    }
  };

  const look = document.querySelector(".look");
  if (look) {
    const named = () => {
      const pick = (name) => look.querySelector(`input[name="${name}"]:checked`)?.parentElement.textContent.replace(/ \(.*/, "").trim() ?? "";
      look.querySelector(".look-now").textContent = `${pick("look-scheme")} · ${pick("look-mode")}`;
      look.querySelector("summary").setAttribute("aria-label", `Appearance: ${pick("look-scheme")}, ${pick("look-mode")}`);
    };
    for (const radio of look.querySelectorAll('input[name="look-scheme"]')) {
      radio.checked = radio.value === root.dataset.scheme;
      radio.addEventListener("change", () => {
        root.dataset.scheme = radio.value;
        sketchbookOnly();
        save("scheme", radio.value);
        named();
      });
    }
    for (const radio of look.querySelectorAll('input[name="look-mode"]')) {
      radio.checked = radio.value === (root.dataset.mode || "");
      radio.addEventListener("change", () => {
        if (radio.value) root.dataset.mode = radio.value; else delete root.dataset.mode;
        save("mode", radio.value);
        named();
      });
    }
    named();
    // A click outside the menu, or Escape, closes it.
    const close = (event) => {
      if (!look.open) return;
      if (event.key ? event.key === "Escape" : !look.contains(event.target)) {
        look.open = false;
        if (event.key) look.querySelector("summary").focus();
      }
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
  }

  // A link into a closed fold, such as a requirement, opens the fold so the target shows.
  const openTarget = () => {
    // An address with no `#` gives "", which is not null: `?.` would then call "".closest and
    // throw, stopping everything below it, including the sidebar marker.
    const target = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
    const fold = target?.closest("details");
    if (fold && !fold.open) { fold.open = true; target.scrollIntoView({ block: "center" }); }
  };
  addEventListener("hashchange", openTarget);
  openTarget();

  const menu = document.querySelector(".menu");
  const side = document.querySelector(".side");
  const scrim = document.querySelector(".scrim");
  const main = document.querySelector("main");
  const tocs = [...document.querySelectorAll(".toc")];
  const phone = matchMedia("(max-width: 760px)");
  const sectionsView = side?.querySelector('.view[data-view="sections"]') ?? null;
  const subViews = side ? [...side.querySelectorAll('.view[data-view]:not([data-view="sections"])')] : [];
  const hasViews = Boolean(sectionsView && subViews.length);

  const listEdges = (el) => {
    if (!el) return;
    el.classList.toggle("more-above", el.scrollTop > 1);
    el.classList.toggle("more-below", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  const centerActiveIn = (container) => {
    if (!container) return;
    const active = container.querySelector("[aria-current]");
    if (active && container.scrollHeight > container.clientHeight) {
      const box = container.getBoundingClientRect(), at = active.getBoundingClientRect();
      if (box.height > 0) container.scrollTop += at.top + at.height / 2 - (box.top + box.height / 2);
    }
    listEdges(container);
  };
  const visibleSubView = () => subViews.find((v) => !v.hidden) ?? null;
  const currentSubView = () => subViews.find((v) =>
    v.querySelector("[aria-current]") || side.querySelector(`[data-open-view="${v.dataset.view}"][aria-current]`)) ?? null;
  const setView = (name, { focus = false } = {}) => {
    if (!hasViews) return;
    sectionsView.hidden = name !== "sections";
    for (const v of subViews) v.hidden = v.dataset.view !== name;
    const view = subViews.find((v) => v.dataset.view === name);
    if (view) {
      requestAnimationFrame(() => centerActiveIn(view.querySelector(".list")));
      if (focus) view.querySelector('input[type="search"]')?.focus({ preventScroll: true });
    }
  };
  const setMenu = (open, { returnFocus = false } = {}) => {
    if (!menu || !side) return;
    if (open) {
      const top = document.querySelector("header.top")?.getBoundingClientRect();
      if (top && top.bottom > 0) root.style.setProperty("--top-h", `${Math.round(top.bottom)}px`);
    }
    side.classList.toggle("open", open);
    document.body.classList.toggle("menu-open", hasViews && phone.matches && open);
    menu.setAttribute("aria-expanded", String(open));
    const behind = hasViews && phone.matches && open;
    if (main) main.inert = behind;
    for (const t of tocs) t.inert = behind;
    if (behind) {
      const target = currentSubView();
      setView(target ? target.dataset.view : "sections");
      side.focus({ preventScroll: true });
    } else if (returnFocus) {
      menu.focus();
    }
  };

  if (menu && side) {
    menu.addEventListener("click", () => setMenu(!side.classList.contains("open"), { returnFocus: side.classList.contains("open") }));
  }
  scrim?.addEventListener("click", () => setMenu(false, { returnFocus: true }));
  phone.addEventListener("change", () => {
    if (!phone.matches && side?.classList.contains("open")) setMenu(false);
    for (const v of subViews) listEdges(v.querySelector(".list"));
  });

  if (hasViews) {
    const highlightLabel = (el, text, q) => {
      el.textContent = "";
      const at = q ? text.toLowerCase().indexOf(q) : -1;
      if (at < 0) { el.textContent = text; return; }
      const m = document.createElement("mark");
      m.textContent = text.slice(at, at + q.length);
      el.append(text.slice(0, at), m, text.slice(at + q.length));
    };
    for (const btn of side.querySelectorAll("[data-open-view]")) {
      btn.addEventListener("click", () => setView(btn.dataset.openView, { focus: !phone.matches }));
    }
    for (const view of subViews) {
      const listEl = view.querySelector(".list");
      const input = view.querySelector('input[type="search"]');
      const clearBtns = [...view.querySelectorAll("[data-clear-filter]")];
      const countEl = view.querySelector(".count");
      const emptyEl = view.querySelector(".empty-state");
      const overview = listEl?.querySelector("a.overview");
      const sep = listEl?.querySelector(".overview-sep");
      const items = listEl ? [...listEl.querySelectorAll("a[data-skill]")] : [];
      const headings = listEl ? [...listEl.querySelectorAll("h3")] : [];
      const applyFilter = () => {
        const raw = input?.value ?? "";
        const q = raw.trim().toLowerCase();
        const searchClear = view.querySelector(".search-box [data-clear-filter]");
        if (searchClear) searchClear.hidden = !raw;
        let shown = 0;
        for (const a of items) {
          const match = !q || a.dataset.title.toLowerCase().includes(q) || a.dataset.slug.includes(q);
          a.hidden = !match;
          highlightLabel(a.querySelector(".label"), a.dataset.title, q);
          if (match) shown++;
        }
        for (const h of headings) {
          let n = h.nextElementSibling, any = false;
          while (n && n.tagName === "A") { any ||= !n.hidden; n = n.nextElementSibling; }
          h.hidden = !any;
        }
        if (overview) overview.hidden = Boolean(q);
        if (sep) sep.hidden = Boolean(q);
        if (emptyEl) emptyEl.hidden = shown > 0;
        if (countEl) {
          countEl.textContent = !q
            ? `${items.length} ${items.length === 1 ? "skill" : "skills"}`
            : shown === 0 ? "No skill matches" : shown === 1 ? "1 skill matches" : `${shown} skills match`;
        }
        requestAnimationFrame(() => listEdges(listEl));
      };
      view.querySelector("[data-back-sections]")?.addEventListener("click", () => {
        setView("sections");
        side.querySelector(`[data-open-view="${view.dataset.view}"]`)?.focus();
      });
      input?.addEventListener("input", applyFilter);
      for (const cb of clearBtns) {
        cb.addEventListener("click", () => {
          if (input) input.value = "";
          applyFilter();
          input?.focus();
        });
      }
      listEl?.addEventListener("scroll", () => listEdges(listEl), { passive: true });
      applyFilter();
    }
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      const activeSub = visibleSubView();
      const input = activeSub?.querySelector('input[type="search"]');
      if (activeSub && input?.value && side.contains(document.activeElement)) {
        input.value = "";
        input.dispatchEvent(new Event("input"));
        return;
      }
      if (phone.matches && side.classList.contains("open")) {
        setMenu(false, { returnFocus: true });
        return;
      }
      if (activeSub && side.contains(document.activeElement)) {
        setView("sections");
        side.querySelector(`[data-open-view="${activeSub.dataset.view}"]`)?.focus();
      }
    });
  }

  const book = document.querySelector(".spec-book");
  if (book && side) {
    const sheet = () => (location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1)))?.closest(".spec-sheet") : null)
      ?? book.querySelector(".spec-sheet:has(:target)") ?? book.querySelector(".spec-sheet.start");
    const markSpec = (initial = false) => {
      const article = sheet()?.querySelector("article");
      const articleId = article?.id;
      const ownerId = article?.dataset.navOwner || articleId;
      for (const el of side.querySelectorAll("[aria-current]")) el.removeAttribute("aria-current");
      if (hasViews) {
        const exact = articleId ? side.querySelector(`a[href="#${CSS.escape(articleId)}"]`) : null;
        if (exact) exact.setAttribute("aria-current", "page");
        let matchedSub = null;
        for (const view of subViews) {
          const owns = view.dataset.overviewHref === `#${ownerId}` || Boolean(exact && view.contains(exact));
          if (owns) {
            side.querySelector(`[data-open-view="${view.dataset.view}"]`)?.setAttribute("aria-current", "true");
            matchedSub = view;
          }
        }
        if (initial) {
          setView(matchedSub ? matchedSub.dataset.view : "sections");
        } else if (visibleSubView()) {
          requestAnimationFrame(() => centerActiveIn(visibleSubView()?.querySelector(".list")));
        }
      } else {
        for (const link of side.querySelectorAll("a")) {
          if (link.hash === `#${ownerId}`) link.setAttribute("aria-current", "page");
          else link.removeAttribute("aria-current");
        }
      }
    };
    addEventListener("hashchange", () => markSpec(false));
    markSpec(true);
    side.addEventListener("click", (event) => {
      if (event.target.closest("a") && side.classList.contains("open")) {
        setMenu(false);
        requestAnimationFrame(() => {
          const h1 = sheet()?.querySelector("h1");
          if (h1) { h1.tabIndex = -1; h1.focus(); }
        });
      }
    });
  } else if (side && hasViews) {
    side.addEventListener("click", (event) => {
      if (event.target.closest("a") && side.classList.contains("open")) {
        setMenu(false);
        const h1 = main?.querySelector("h1");
        if (h1) { h1.tabIndex = -1; h1.focus(); }
      }
    });
  }

  for (const group of document.querySelectorAll(".menu-id")) {
    const button = group.querySelector("button");
    const value = button.firstElementChild;
    const status = group.querySelector("[role=status]");
    let reset;
    button.addEventListener("click", async () => {
      let state = "copied", message = "Copied";
      try {
        await navigator.clipboard.writeText(value.textContent);
      } catch {
        state = "failed";
        message = "Couldn’t copy";
      }
      button.dataset.state = state;
      button.title = message;
      status.textContent = message;
      clearTimeout(reset);
      reset = setTimeout(() => {
        delete button.dataset.state;
        button.title = "Copy menu ID";
        status.textContent = "";
      }, 2000);
    });
  }

  const links = [...document.querySelectorAll(".toc a")];
  const heads = links.map((a) => document.getElementById(a.hash.slice(1))).filter(Boolean);
  // The heading the reader is in is the last one above the line under the header; hidden ones
  // (a filtered-out glossary term) are skipped. The list scrolls to keep that entry in view.
  // At the end of the page the last few headings can never reach the top: there the one a link
  // just jumped to wins, or else the last one on screen.
  const mark = () => {
    const shown = heads.filter((h) => h.getClientRects().length);
    let here = shown[0];
    for (const head of shown) if (head.getBoundingClientRect().top < 120) here = head;
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) {
      const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
      const onScreen = shown.filter((h) => h.getBoundingClientRect().top < innerHeight);
      here = target && onScreen.includes(target) ? target : onScreen.at(-1) ?? here;
    }
    let current;
    for (const a of links) {
      const on = Boolean(here) && a.hash === `#${here.id}`;
      a.classList.toggle("here", on);
      if (on) { a.setAttribute("aria-current", "location"); current = a; } else a.removeAttribute("aria-current");
    }
    // Keep the highlighted entry in the middle of the list. Near either end the list cannot
    // scroll further, so the first entries stay at the top and the last at the bottom.
    const toc = current?.closest(".toc");
    if (current && toc && toc.scrollHeight > toc.clientHeight) {
      const box = toc.getBoundingClientRect(), at = current.getBoundingClientRect();
      toc.scrollTop += at.top + at.height / 2 - (box.top + box.height / 2);
    }
  };
  addEventListener("scroll", mark, { passive: true });
  addEventListener("glossary:filtered", mark);
  addEventListener("hashchange", mark);
  mark();

  // The sidebar opens on the page being read, wherever it sits in a long list.
  if (hasViews) {
    centerActiveIn(visibleSubView()?.querySelector(".list") ?? sectionsView);
  } else {
    centerActiveIn(side);
  }

  // A list taller than its box fades at the edge where more of it is hidden.
  const lists = [hasViews ? sectionsView : side, ...subViews.map((v) => v.querySelector(".list")), ...tocs].filter(Boolean);
  for (const list of lists) list.addEventListener("scroll", () => listEdges(list), { passive: true });

  // Anything wider than its box (a diagram, a table on a phone, a long line of code) says it
  // scrolls: overlay scrollbars show nothing until the reader has already scrolled. A wide diagram
  // brings its own line from the build; the rest get one here, shown while they overflow.
  const boxes = [...document.querySelectorAll("main figure.diagram .drawing, main table, main pre")];
  const hintFor = (box) => {
    const figure = box.closest("figure.diagram");
    const existing = figure ? figure.querySelector(".scroll-hint") : (box.closest(".sk.table") ?? box).previousElementSibling;
    if (existing?.matches(".scroll-hint")) return existing;
    const hint = Object.assign(document.createElement("p"), { className: "scroll-hint", textContent: "Scroll sideways for the rest →" });
    hint.dataset.auto = "";
    figure ? figure.prepend(hint) : (box.closest(".sk.table") ?? box).before(hint);
    return hint;
  };
  // A code block's code is its scroller, and the frame's offset shadow sits outside it, so its
  // scrollWidth is honest. Elsewhere wider means its content, not scrollWidth: that shadow is drawn
  // inside the box and reaches a few pixels past it, which scrollWidth counts.
  const wider = (box) => {
    const code = box.querySelector(":scope > code");
    if (code && getComputedStyle(code).overflowX !== "visible") return code.scrollWidth > code.clientWidth + 1;
    const r = box.getBoundingClientRect();
    const edge = r.left + box.clientLeft - box.scrollLeft + box.clientWidth - parseFloat(getComputedStyle(box).paddingRight);
    return [...box.children].some((c) => c.getBoundingClientRect().right > edge + 1);
  };
  const fits = () => {
    for (const list of lists) listEdges(list);
    for (const box of boxes) {
      const over = wider(box);
      const hint = over ? hintFor(box) : box.closest("figure.diagram")?.querySelector(".scroll-hint[data-auto]") ?? (box.closest(".sk.table") ?? box).previousElementSibling;
      if (hint?.matches(".scroll-hint[data-auto]")) hint.hidden = !over;
    }
  };
  addEventListener("resize", fits);
  addEventListener("load", fits);
  fits();
});
