const planTabList = document.querySelector('[data-plan-tabs]');
const planTabs = [...planTabList.querySelectorAll('[role="tab"]')];
const planPanels = planTabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls')));

function showPlanTab(index) {
  planTabs.forEach((tab, i) => {
    tab.setAttribute('aria-selected', i === index);
    tab.tabIndex = i === index ? 0 : -1;
    planPanels[i].hidden = i !== index;
  });
}

function activatePlanTab(index) {
  showPlanTab(index);
  const hash = `#${planPanels[index].id}`;
  if (location.hash !== hash) history.pushState(null, '', hash);
}

function showLinkedPlanTab() {
  const target = document.getElementById(location.hash.slice(1));
  showPlanTab(target && planPanels[1].contains(target) ? 1 : 0);
}

planTabs.forEach((tab, i) => {
  tab.addEventListener('click', () => activatePlanTab(i));
  tab.addEventListener('keydown', (event) => {
    const next = { ArrowLeft: 1 - i, ArrowRight: 1 - i, Home: 0, End: 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    planTabs[next].focus();
    activatePlanTab(next);
  });
});
window.addEventListener('hashchange', showLinkedPlanTab);
window.addEventListener('popstate', showLinkedPlanTab);
showLinkedPlanTab();
