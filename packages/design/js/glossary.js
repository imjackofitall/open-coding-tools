// The glossary's filter: source checkboxes and a search over each term, its synonyms and its
// kitchen word. The choice is kept in the URL (?q=&source=), so a filtered view can be linked.
addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector(".glossary-filter");
  if (!form) return;
  const terms = [...document.querySelectorAll(".glossary-terms .term")];
  const search = form.querySelector('input[name="q"]');
  const boxes = [...form.querySelectorAll('input[name="source"]')];
  const count = form.querySelector(".glossary-count");
  const none = document.querySelector(".glossary-none");

  const params = new URLSearchParams(location.search);
  if (params.has("q")) search.value = params.get("q");
  if (params.has("source")) {
    const picked = params.getAll("source");
    for (const box of boxes) box.checked = picked.includes(box.value);
  }

  const apply = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const on = new Set(boxes.filter((b) => b.checked).map((b) => b.value));
    let shown = 0;
    for (const term of terms) {
      const text = `${term.dataset.names} ${term.textContent.toLowerCase()}`;
      const visible = on.has(term.dataset.source) && words.every((w) => text.includes(w));
      term.hidden = !visible;
      const entry = document.querySelector(`.toc a[href="#${CSS.escape(term.id)}"]`);
      if (entry) entry.parentElement.hidden = !visible;
      if (visible) shown++;
    }
    count.textContent = `${shown} of ${terms.length} terms`;
    none.hidden = shown > 0;
    // Each letter jumps to its first shown term, and disappears when none is shown.
    for (const letter of document.querySelectorAll(".glossary-letters a")) {
      const first = terms.find((t) => !t.hidden && t.dataset.letter === letter.dataset.letter);
      letter.hidden = !first;
      if (first) letter.setAttribute("href", `#${first.id}`);
    }
    const next = new URLSearchParams();
    if (search.value) next.set("q", search.value);
    if (on.size !== boxes.length) for (const s of on) next.append("source", s);
    history.replaceState(null, "", `${location.pathname}${next.size ? `?${next}` : ""}${location.hash}`);
    dispatchEvent(new Event("glossary:filtered"));
  };
  form.addEventListener("input", apply);
  form.addEventListener("submit", (event) => event.preventDefault());
  apply();
});
