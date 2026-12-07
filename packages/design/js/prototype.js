// The prototype block's controls (kit/prototype.ts draws the block). Each tab list and size group is
// one Tab stop, with arrow keys, Home and End inside it (WAI-ARIA APG). A size reloads the frame fresh
// at that window, which is always its real size, so its media queries fire; it's scaled down to fit.
for (const fig of document.querySelectorAll("figure[data-prototype]")) {
  const tabs = [...fig.querySelectorAll('[role="tab"]')];
  const sizes = [...fig.querySelectorAll('[role="radio"]')];
  const stage = fig.querySelector(".proto-stage");
  const device = fig.querySelector(".proto-device");
  const frame = device.querySelector("iframe");
  const note = fig.querySelector(".proto-note");
  const doc = frame.srcdoc;
  let size = sizes[0];

  const select = (buttons, chosen, attr) =>
    buttons.forEach((b) => { b.setAttribute(attr, b === chosen); b.tabIndex = b === chosen ? 0 : -1; });
  const roving = (buttons, pick) => buttons.forEach((b, i) => b.addEventListener("keydown", (e) => {
    const n = buttons.length;
    const j = { ArrowRight: (i + 1) % n, ArrowDown: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (j === undefined) return;
    e.preventDefault();
    buttons[j].focus();
    pick(buttons[j]);
  }));

  // The whole window, never taller than 728px of screen; the stage hugs it so no empty band shows.
  function fit() {
    if (!stage.clientWidth) return;
    const w = Number(size.dataset.width), h = Number(size.dataset.height);
    const s = Math.min(1, (stage.clientWidth - 32) / w, 728 / h);
    Object.assign(frame.style, { width: `${w}px`, height: `${h}px`, transform: `scale(${s})` });
    Object.assign(device.style, { width: `${w * s}px`, height: `${h * s}px` });
    stage.style.height = `${h * s + 32}px`;
  }
  function pickSize(b) {
    size = b;
    select(sizes, b, "aria-checked");
    note.textContent = b.dataset.note;
    note.hidden = !b.dataset.note;
    frame.srcdoc = doc;
    fit();
  }
  function show(t) {
    select(tabs, t, "aria-selected");
    for (const x of tabs) document.getElementById(x.getAttribute("aria-controls")).hidden = x !== t;
    fit();
  }

  for (const b of sizes) b.addEventListener("click", () => pickSize(b));
  for (const t of tabs) t.addEventListener("click", () => show(t));
  roving(sizes, pickSize);
  roving(tabs, show);
  // Refit on the next frame: fit() sets the stage height, and doing that inside the observer's own callback loops.
  new ResizeObserver(() => requestAnimationFrame(fit)).observe(stage);
  fit();
}
