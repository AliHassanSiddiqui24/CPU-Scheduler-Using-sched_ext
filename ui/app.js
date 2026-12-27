// Shared by all pages: building elements, version names, tabs, tooltip.
"use strict";

const $ = id => document.getElementById(id);

function build(node, attributes, children) {
  for (const [name, value] of Object.entries(attributes || {})) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (value === true) node.setAttribute(name, "");
    else if (value !== false && value != null) node.setAttribute(name, value);
  }
  node.append(...children.filter(child => child != null));
  return node;
}
const el = (tag, attributes, ...children) => build(document.createElement(tag), attributes, children);
const svg = (tag, attributes, ...children) =>
  build(document.createElementNS("http://www.w3.org/2000/svg", tag), attributes, children);

const VERSIONS = {
  naive: { tag: "V1", name: "Naive", idea: "urgent always first" },
  llc: { tag: "V2", name: "Per-L3 queues", idea: "deadlines, short turns" },
  adaptive: { tag: "V3", name: "Adaptive", idea: "interrupts, tunes itself" },
};
const label = sched => VERSIONS[sched] ? `${VERSIONS[sched].tag} ${VERSIONS[sched].name}` : "Linux default";

const ms = us => {
  const value = us / 1000;
  return value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
};
const median = list => {
  const sorted = [...list].sort((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

// ---- Tooltip: any element with data-tip="value|explanation" ----

document.addEventListener("pointermove", event => {
  const target = event.target.closest?.("[data-tip]"), tip = $("tip");
  tip.hidden = !target;
  if (!target) return;
  const [value, ...rest] = target.dataset.tip.split("|");
  tip.replaceChildren(el("b", {}, value), ...rest.map(line => el("span", {}, line)));
  const box = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(event.clientX + 14, innerWidth - box.width - 8)}px`;
  tip.style.top = `${event.clientY + box.height + 24 > innerHeight ? event.clientY - box.height - 12 : event.clientY + 18}px`;
});

// ---- Tabs ----

const PAGES = ["live", "theory", "docker", "results"];

function openPage(name) {
  if (!PAGES.includes(name)) name = "live";
  for (const page of PAGES) {
    $(`page-${page}`).hidden = page !== name;
    $(`tab-${page}`).setAttribute("aria-selected", page === name);
    $(`tab-${page}`).tabIndex = page === name ? 0 : -1;
  }
  document.body.dataset.page = name;
  scrollTo(0, 0);
  dispatchEvent(new Event("resize"));     // charts measure their space again
}

for (const page of PAGES) $(`tab-${page}`).addEventListener("click", () => { location.hash = page; });
document.querySelector("nav").addEventListener("keydown", event => {
  const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!move) return;
  event.stopPropagation();
  const next = PAGES[(PAGES.indexOf(document.body.dataset.page) + move + PAGES.length) % PAGES.length];
  location.hash = next;
  $(`tab-${next}`).focus();
});
addEventListener("hashchange", () => openPage(location.hash.slice(1)));
