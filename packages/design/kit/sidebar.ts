// Shared sidebar markup for docs/ (Eleventy) and specifications/ (kit/page.ts).
// Pure and deterministic: emits a Sections view and any grouped drill-in sub-view (Skills)
// without inline script, so both surfaces share one CSS and appearance.js contract.
import { escapeHtml } from "./header.ts";

export type SidebarGroupItem = {
  href: string;
  title: string;
  slug: string;
  tag?: string;
  current?: boolean;
};

export type SidebarSubView = {
  id: string;
  label: string;
  overviewHref: string;
  overviewTitle: string;
  overviewCurrent?: boolean;
  active?: boolean;
  groups: readonly { name: string; items: readonly SidebarGroupItem[] }[];
};

export type SidebarLinkItem = {
  href: string;
  title: string;
  subpage?: boolean;
  current?: boolean;
  subView?: SidebarSubView;
};

export type SidebarSection = {
  heading?: string;
  items: readonly SidebarLinkItem[];
};

const CHEVRON_RIGHT = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';
const CHEVRON_LEFT = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8 10 12.5"/></svg>';
const SEARCH_ICON = '<svg class="search-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>';
const CLEAR_ICON = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';

function renderItem(item: SidebarLinkItem): string {
  if (item.subView) {
    const total = item.subView.groups.reduce((sum, g) => sum + g.items.length, 0);
    return `<button type="button" class="opener" data-open-view="${escapeHtml(item.subView.id)}"${item.subView.active ? ' aria-current="true"' : ""}>${escapeHtml(item.title)}<span class="meta"><span class="badge">${total}</span>${CHEVRON_RIGHT}</span></button>`;
  }
  return `<a href="${escapeHtml(item.href)}"${item.subpage ? ' class="sub"' : ""}${item.current ? ' aria-current="page"' : ""}>${escapeHtml(item.title)}</a>`;
}

function renderSubView(view: SidebarSubView, backLabel: string): string {
  const total = view.groups.reduce((sum, g) => sum + g.items.length, 0);
  const id = escapeHtml(view.id);
  const label = escapeHtml(view.label);
  const lower = escapeHtml(view.label.toLowerCase());
  const groupsHtml = view.groups
    .filter((g) => g.items.length > 0)
    .map((g) => `<h3>${escapeHtml(g.name)}</h3>${g.items.map((item) =>
      `<a href="${escapeHtml(item.href)}" data-skill data-title="${escapeHtml(item.title)}" data-slug="${escapeHtml(item.slug)}"${item.current ? ' aria-current="page"' : ""}><span class="label">${escapeHtml(item.title)}</span>${item.tag ? `<span class="tag">${escapeHtml(item.tag)}</span>` : ""}</a>`).join("")}`)
    .join("");
  return `<div class="view" data-view="${id}" data-overview-href="${escapeHtml(view.overviewHref)}"${view.active ? "" : " hidden"}>`
    + `<h2 class="sr-only">${label}</h2>`
    + `<div class="head">`
    + `<button type="button" class="back" data-back-sections>${CHEVRON_LEFT}<span>${escapeHtml(backLabel)}</span></button>`
    + `<div class="search-box">${SEARCH_ICON}<label class="sr-only" for="side-filter-${id}">Filter ${lower}</label><input id="side-filter-${id}" type="search" autocomplete="off" placeholder="Filter ${total} ${lower}"><button class="clear-btn" type="button" data-clear-filter aria-label="Clear filter" hidden>${CLEAR_ICON}</button></div>`
    + `<p class="count" role="status">${total} ${total === 1 ? "skill" : "skills"}</p>`
    + `</div>`
    + `<div class="list">`
    + `<a class="overview" href="${escapeHtml(view.overviewHref)}"${view.overviewCurrent ? ' aria-current="page"' : ""}>${escapeHtml(view.overviewTitle)}</a>`
    + `<hr class="overview-sep">`
    + groupsHtml
    + `<div class="empty-state" hidden><p>No skills match that filter.</p><button type="button" data-clear-filter>Clear filter</button></div>`
    + `</div></div>`;
}

/** Renders the shared <nav class="side"> sidebar for both docs/ and specifications/. */
export function renderSidebar(
  sections: readonly SidebarSection[],
  opts: { label: string; backLabel?: string },
): string {
  const subViews = sections.flatMap((s) => s.items.flatMap((i) => (i.subView ? [i.subView] : [])));
  const sectionsHtml = sections
    .filter((s) => s.items.length > 0)
    .map((s) => `${s.heading ? `<h2>${escapeHtml(s.heading)}</h2>` : ""}${s.items.map(renderItem).join("")}`)
    .join("");
  if (subViews.length === 0) {
    return `<nav class="side" id="sections" aria-label="${escapeHtml(opts.label)}" tabindex="-1">${sectionsHtml}</nav>`;
  }
  const hasActiveSub = subViews.some((v) => v.active);
  const backLabel = opts.backLabel ?? "Sections";
  return `<nav class="side has-views" id="sections" aria-label="${escapeHtml(opts.label)}" tabindex="-1">`
    + `<div class="view" data-view="sections"${hasActiveSub ? " hidden" : ""}>${sectionsHtml}</div>`
    + subViews.map((v) => renderSubView(v, backLabel)).join("")
    + `</nav>`;
}
