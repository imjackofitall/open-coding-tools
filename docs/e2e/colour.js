// Colour as a reader meets it: the WCAG contrast between two computed colours, and what an element
// paints (its ink, and the filled shape behind it, drawn by the element or a ::before/::after).

export const rgb = (c) => (c?.match(/[\d.]+/g) || []).slice(0, 3).map(Number);

export function contrast(a, b) {
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// Runs in the page: locator.evaluate(paint, label). `label` names the pseudo-element that draws the
// element's text, when that is not the element itself.
export function paint(el, label) {
  const filled = (s) => {
    const [, , , alpha = 1] = (s.backgroundColor.match(/[\d.]+/g) || []).map(Number);
    return s.content !== "none" && alpha > 0;
  };
  const shape = [getComputedStyle(el), getComputedStyle(el, "::before"), getComputedStyle(el, "::after")].find(filled);
  const text = getComputedStyle(el, label ?? null);
  return { ink: text.color, label: text.content, fill: shape?.backgroundColor, width: shape?.width, height: shape?.height,
    radius: shape?.borderRadius };
}
