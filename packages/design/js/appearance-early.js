// Loaded in <head>, before the first paint: the reader's scheme and mode from ?scheme= / ?mode= or
// storage (key prefix in <html data-store>), Sketchbook and the device's mode until they pick.
// Sketchbook's stylesheets (.sketchbook-only, a <link> or an inlined <style>) are switched on only in that scheme.
(() => {
  const root = document.documentElement;
  const store = root.dataset.store || "design";
  try {
    const q = new URLSearchParams(location.search);
    const scheme = q.get("scheme") || localStorage.getItem(`${store}.scheme`);
    if (["sketchbook", "classic", "clean"].includes(scheme)) root.dataset.scheme = scheme;
    const mode = q.get("mode") || localStorage.getItem(`${store}.mode`);
    if (["light", "dark"].includes(mode)) root.dataset.mode = mode;
  } catch {}
  for (const link of document.querySelectorAll(".sketchbook-only")) {
    link.media = root.dataset.scheme === "sketchbook" ? "all" : "not all";
  }
})();
