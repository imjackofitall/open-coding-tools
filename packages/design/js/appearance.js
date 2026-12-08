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
  if (menu && side) menu.addEventListener("click", () => menu.setAttribute("aria-expanded", side.classList.toggle("open")));
  const book = document.querySelector(".spec-book");
  if (book && side) {
    const sheet = () => book.querySelector(".spec-sheet:has(:target)") ?? book.querySelector(".spec-sheet.start");
    const markSpec = () => {
      const id = sheet()?.querySelector("article")?.id;
      for (const link of side.querySelectorAll("a")) {
        if (link.hash === `#${id}`) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      }
    };
    addEventListener("hashchange", markSpec);
    markSpec();
    side.addEventListener("click", (event) => {
      if (event.target.closest("a") && side.classList.contains("open")) menu.click();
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
  const here = side?.querySelector("[aria-current]");
  if (here && side.scrollHeight > side.clientHeight) {
    const box = side.getBoundingClientRect(), at = here.getBoundingClientRect();
    side.scrollTop += at.top + at.height / 2 - (box.top + box.height / 2);
  }

  // A list taller than its box fades at the edge where more of it is hidden.
  const edges = (list) => {
    list.classList.toggle("more-above", list.scrollTop > 1);
    list.classList.toggle("more-below", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  };
  const lists = [side, ...document.querySelectorAll(".toc")].filter(Boolean);
  for (const list of lists) list.addEventListener("scroll", () => edges(list), { passive: true });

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
    for (const list of lists) edges(list);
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
