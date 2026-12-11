// Skills catalogue search/filter and Rendered / Raw SKILL.md view toggle.
addEventListener("DOMContentLoaded", () => {
  for (const root of document.querySelectorAll("[data-skills-catalogue]")) {
    const search = root.querySelector('input[type="search"]');
    const filters = [...root.querySelectorAll("[data-skill-filter]")];
    const cards = [...root.querySelectorAll(".skill-card")];
    const groups = [...root.querySelectorAll("[data-skill-group]")];
    const empty = root.querySelector(".skills-empty");
    let activeFilter = "all";

    const apply = () => {
      const words = (search?.value ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean);
      let visibleTotal = 0;
      for (const card of cards) {
        const groupMatch = activeFilter === "all"
          || (activeFilter === "manual" ? card.dataset.manual === "true"
            : activeFilter === "auto" ? card.dataset.manual !== "true"
              : card.dataset.group === activeFilter);
        const text = card.dataset.search ?? "";
        const show = groupMatch && words.every((w) => text.includes(w));
        card.hidden = !show;
        if (show) visibleTotal++;
      }
      for (const group of groups) {
        const shown = group.querySelectorAll(".skill-card:not([hidden])").length;
        group.hidden = shown === 0;
        const count = group.querySelector(".skills-group-count");
        if (count) count.textContent = String(shown);
      }
      if (empty) empty.hidden = visibleTotal > 0;
    };

    for (const btn of filters) {
      btn.addEventListener("click", () => {
        activeFilter = btn.dataset.skillFilter || "all";
        for (const other of filters) other.setAttribute("aria-pressed", String(other === btn));
        apply();
      });
    }
    search?.addEventListener("input", apply);
    apply();
  }

  for (const doc of document.querySelectorAll("[data-skill-doc]")) {
    const rendered = doc.querySelector(".skill-rendered");
    const raw = doc.querySelector(".skill-raw");
    const buttons = [...doc.querySelectorAll("[data-skill-view]")];
    for (const btn of buttons) {
      btn.addEventListener("click", () => {
        const showRaw = btn.dataset.skillView === "raw";
        if (rendered) rendered.hidden = showRaw;
        if (raw) raw.hidden = !showRaw;
        for (const other of buttons) other.setAttribute("aria-pressed", String(other === btn));
      });
    }
  }
});
