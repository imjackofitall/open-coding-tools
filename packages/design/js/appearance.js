// The page's behaviour: the Appearance menu (scheme and mode), the phone menu, and the
// "On this page" marker that follows the reader.
addEventListener("DOMContentLoaded", () => {
  const root = document.documentElement;
  const store = root.dataset.store || "design";
  const save = (key, value) => {
    try { value ? localStorage.setItem(`${store}.${key}`, value) : localStorage.removeItem(`${store}.${key}`); } catch {}
  };
  const sketchbookOnly = () => {
    for (const link of document.querySelectorAll("link.sketchbook-only")) {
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

  const menu = document.querySelector(".menu");
  const side = document.querySelector(".side");
  if (menu && side) menu.addEventListener("click", () => menu.setAttribute("aria-expanded", side.classList.toggle("open")));

  const links = [...document.querySelectorAll(".toc a")];
  const heads = links.map((a) => document.getElementById(a.hash.slice(1))).filter(Boolean);
  const toc = document.querySelector(".toc");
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
    if (current && toc && toc.scrollHeight > toc.clientHeight) {
      const box = toc.getBoundingClientRect(), at = current.getBoundingClientRect();
      toc.scrollTop += at.top + at.height / 2 - (box.top + box.height / 2);
    }
  };
  addEventListener("scroll", mark, { passive: true });
  addEventListener("glossary:filtered", mark);
  addEventListener("hashchange", mark);
  mark();
});
