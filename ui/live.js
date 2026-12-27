// The Live page. handle(event) receives every report from the test machine
// (or from the recording) and updates what is on screen.
"use strict";

const PINS = [
  ["select_cpu", "find a free CPU"], ["enqueue", "join a queue"],
  ["dispatch", "give a CPU its next task"], ["tick", "check every millisecond"],
  ["runnable", "a task starts waiting"], ["running", "a task starts running"],
  ["stopping", "a task stops: measure it"],
];

const live = {};
function resetLive() {
  Object.assign(live, {
    ready: false, sched: null, moving: null, load: true, flood: false, latency: [],
    ctl: null, programs: new Map(), trace: null, hello: null, startup: null,
  });
}
resetLive();

let act = () => {};       // set by source.js: sends a button press

// ---- Cartridges ------------------------------------------------------------

const carts = {};
for (const [mode, version] of Object.entries(VERSIONS)) {
  carts[mode] = el("button", { type: "button", class: "cart", onclick: () => press(mode) },
    el("b", {}, version.tag), el("span", {}, el("strong", {}, version.name), version.idea));
  $("rack").append(el("div", { class: "bay" }, carts[mode]));
}

function press(mode) {
  if (live.moving) return;
  act(live.sched === mode ? { cmd: "unplug" } : { cmd: "plug", mode });
}

/** Slide a cartridge to "rack", "gate" or "slot". */
function place(mode, spot) {
  const cart = carts[mode];
  cart.dataset.spot = spot;
  if (spot === "rack") { cart.style.transform = ""; return; }
  const home = cart.parentElement.getBoundingClientRect();
  const goal = $(spot).getBoundingClientRect();
  const x = goal.left + (goal.width - home.width) / 2 - home.left;
  const y = goal.top + (goal.height - home.height) / 2 - home.top;
  cart.style.transform = `translate(${x}px, ${y}px)`;
}

addEventListener("resize", () => {
  for (const mode in carts) place(mode, carts[mode].dataset.spot || "rack");
  drawTrace();
  drawHistory();
});

// ---- Events ----------------------------------------------------------------

function say(text, tone = "") {
  $("now").textContent = text;
  $("now").dataset.tone = tone;
}

const handlers = {
  startup(event) {
    live.startup = event;
    if (!live.ready) say("Starting the test machine: Ubuntu with Linux 7.0 is booting. This takes about 10 seconds.");
    showStartup();
  },
  hello(event) {
    live.hello = event;
    live.ready = true;
    $("kernel-version").textContent = event.kernel;
    say("Linux's own scheduler, EEVDF, decides who runs. Click V1, V2 or V3 to plug it in.");
    showStartup();
  },
  down() {
    resetLive();
    $("console").replaceChildren();
    for (const mode in carts) place(mode, "rack");
    showProcess("not running");
    say("The test machine is off. It starts again by itself.", "bad");
  },
  plugging(event) {
    live.moving = event.mode;
    place(event.mode, "gate");
    showProcess("running, loads the code", "on");
    $("gate").dataset.state = "checking";
    $("gate-text").textContent = "checking";
    say(`sched_ctl gives ${VERSIONS[event.mode]?.tag ?? event.mode} to the kernel. The verifier reads every instruction before the code may run.`);
  },
  loaded(event) {
    $("gate").dataset.state = "accepted";
    $("gate-text").textContent = `accepted, ${event.text.match(/\((\d+) ms/)?.[1] ?? "?"} ms`;
  },
  attached(event) {
    live.moving = null;
    live.sched = event.mode;
    live.ctl = null;
    place(event.mode, "slot");
    showProcess("running, keeps it plugged in", "on");
    say(`${label(event.mode)} is plugged in. From now on the kernel asks our code who runs next. No restart was needed.`, "good");
  },
  unplugged(event) {
    live.moving = live.sched = live.ctl = null;
    live.programs.clear();
    showPins();
    if (carts[event.mode]) place(event.mode, "rack");
    $("gate").dataset.state = "";
    $("gate-text").textContent = "";
    if (event.how === "killed") {
      showProcess("killed", "dead");
      say("sched_ctl was killed. The kernel noticed at once, removed our scheduler and went back to EEVDF by itself.", "good");
    } else if (event.how === "kernel") {
      showProcess("told to stop", "dead");
      const stuck = event.reason.match(/\((\S+)\[\d+\] failed to run for ([\d.]+)s/);
      say(stuck ? `The kernel threw it out: a heavy job got no CPU for ${Number(stuck[2]).toFixed(1)} seconds. EEVDF took over, nothing crashed.`
                : `The kernel threw it out (${event.reason}). EEVDF took over, nothing crashed.`, "bad");
    } else {
      showProcess("not running");
      say("Unplugged. EEVDF is back in charge and every program just kept running.");
    }
  },
  state(event) { $("proof").textContent = event.ops ? `${event.state}, ${event.ops}` : event.state; },
  ctl(event) { live.ctl = event; },
  load(event) {
    live.load = event.on;
    $("do-load").checked = event.on;
  },
  flood(event) {
    live.flood = event.on;
    if (event.on) {
      live.question = `${event.threads} urgent programs now want more CPU time than 4 CPUs have. Watch the grey heavy jobs: do they still get a turn?`;
      say(live.question, "bad");
    } else if ($("now").textContent === live.question) {      // nothing else happened meanwhile
      say(`The flood is over. ${live.sched ? label(live.sched) : "EEVDF"} is still in charge, the heavy jobs were not starved.`, "good");
    }
  },
  latency(event) {
    const last = live.latency.at(-1);
    // The second in which something was switched is a mix of two situations.
    event.mixed = Boolean(last) && ["sched", "load", "flood"].some(key => last[key] !== event[key]);
    live.latency.push(event);
    if (live.latency.length > 200) live.latency.shift();
    showNumbers();
    drawHistory();
  },
  programs(event) {
    for (const program of event.list) {
      const old = live.programs.get(program.name);
      const seconds = old ? event.t - old.t : 0;
      const rate = seconds > 0 && program.runs >= old.runs ? (program.runs - old.runs) / seconds : old?.rate ?? null;
      live.programs.set(program.name, { ...program, t: event.t, rate });
    }
    if (!event.list.length) live.programs.clear();
    showPins();
  },
  trace(event) {
    live.trace = event;
    drawTrace();
  },
  console(event) {
    const list = $("console");
    list.append(el("li", { class: event.kind }, event.text));
    while (list.children.length > 60) list.firstChild.remove();
    list.scrollTop = list.scrollHeight;
  },
};

function handle(event) {
  handlers[event.type]?.(event);
  document.body.dataset.sched = live.sched ?? "eevdf";
  $("do-unplug").disabled = $("do-crash").disabled = !live.sched || Boolean(live.moving);
  $("do-flood").disabled = !live.ready || live.flood || Boolean(live.moving);
  $("do-load").disabled = !live.ready;
  for (const [mode, cart] of Object.entries(carts)) {
    cart.disabled = !live.ready || Boolean(live.moving);
    cart.title = live.sched === mode ? "Click to unplug" : "Click to plug in";
  }
}

function showProcess(text, state = "") {
  $("process").dataset.state = state;
  $("process-text").textContent = text;
}

function showPins() {
  const total = [...live.programs.values()].reduce((sum, program) => sum + program.instructions, 0);
  $("pins-title").textContent = total
    ? `Our functions, called by the kernel (${total.toLocaleString("en")} checked instructions)`
    : "Our functions, called by the kernel";
  $("pins").replaceChildren(...PINS.map(([name, meaning]) => {
    const rate = live.programs.get(name)?.rate;
    return el("div", { class: rate ? "pin on" : "pin" }, el("code", {}, name),
      el("b", {}, rate == null ? "–" : `${Math.round(rate).toLocaleString("en")}/s`), el("span", {}, meaning));
  }));
}
showPins();

// ---- Numbers ---------------------------------------------------------------

const clean = (sched, load) => live.latency.filter(x => x.sched === sched && x.load === load && !x.flood && !x.mixed);

function showNumbers() {
  const last = live.latency.at(-1);
  const recent = [];
  for (let i = live.latency.length - 1; i >= 0 && recent.length < 5; i--) {
    const x = live.latency[i];
    if (x.sched !== last.sched || x.load !== last.load || x.flood !== last.flood) break;
    if (x.mixed) break;
    recent.push(x);
  }
  if (!recent.length) { $("p99").textContent = "…"; return; }
  const p99 = median(recent.map(x => x.p99)), p50 = median(recent.map(x => x.p50));
  $("p99").textContent = ms(p99);

  let base = clean("eevdf", last.load).map(x => x.p99), baseName = "Linux default, same run";
  if (base.length) base = median(base);
  else { base = median(BENCH.configs.eevdf.wake_p99); baseName = "Linux default, benchmark"; }
  const comparable = last.sched !== "eevdf" && last.load && !last.flood;
  const rows = [[last.flood ? `${label(last.sched)}, flooded` : label(last.sched), p99]];
  if (comparable) rows.push([baseName, base]);
  const widest = Math.max(...rows.map(row => row[1]));
  $("compare").replaceChildren(...rows.map(([name, value], i) => el("div", { class: i ? "row base" : "row" },
    el("span", {}, name), el("i", { style: `width:${Math.max(1, value / widest * 100)}%` }), el("b", {}, `${ms(value)} ms`))));
  const factor = base / p99;
  $("verdict").textContent = !comparable ? ""
    : factor > 1.15 ? `${factor.toFixed(1)} times shorter than Linux's default`
    : factor < 0.87 ? `${(1 / factor).toFixed(1)} times longer than Linux's default`
    : "About the same as Linux's default";

  const facts = [["Typical delay (P50)", `${ms(p50)} ms`]];
  if (live.sched === "adaptive" && live.ctl) {
    facts.push(["Heavy jobs interrupted", `${live.ctl.preempt.toLocaleString("en")}/s`]);
    facts.push(["Guard, tuned live", `${ms(live.ctl.guard)} ms`]);
  }
  $("facts").replaceChildren(...facts.map(([name, value]) => el("div", {}, el("dt", {}, name), el("dd", {}, value))));
}

// ---- Charts ----------------------------------------------------------------

const KIND = { urgent: "Urgent program", batch: "Heavy job", other: "Other task" };

function drawTrace() {
  const box = $("trace"), width = box.clientWidth, height = box.clientHeight;
  if (!width || !height) return;
  const trace = live.trace;
  if (!trace) { box.replaceChildren(el("p", { class: "empty" }, "The first picture comes in a few seconds.")); return; }
  const left = 66, bottom = 18, gap = 8, rows = trace.cpus.length + trace.urgent.length * 0.72;
  const lane = (height - bottom - gap) / rows, small = lane * 0.72;
  const x = time => left + time / trace.span * (width - left - 2);
  const chart = svg("svg", { width, height, role: "img", "aria-label": "Which task runs on each CPU over 60 milliseconds" });
  const axis = height - bottom;
  for (let t = 0; t <= trace.span; t += 10) {
    chart.append(svg("line", { x1: x(t), x2: x(t), y1: 0, y2: axis, class: "grid" }),
      svg("text", { x: x(t), y: height - 4, class: "axis", "text-anchor": t === 0 ? "start" : t >= trace.span ? "end" : "middle" }, t ? `${t} ms` : "0"));
  }
  const bar = (from, to, y, h, kind, tip) => chart.append(svg("rect", {
    x: x(from), y, width: Math.max(0.7, x(to) - x(from) - (x(to) - x(from) > 3 ? 1 : 0)), height: h, class: `k-${kind}`, "data-tip": tip }));
  trace.cpus.forEach((bars, cpu) => {
    const y = cpu * lane;
    chart.append(svg("text", { x: 0, y: y + lane / 2 + 4, class: "lane" }, `CPU ${cpu}`));
    for (const [from, to, kind] of bars) bar(from, to, y + 1.5, lane - 3, kind, `${(to - from).toFixed(2)} ms|${KIND[kind]} on CPU ${cpu}`);
  });
  let longest = 0;
  trace.urgent.forEach((bars, i) => {
    const y = trace.cpus.length * lane + gap + i * small;
    chart.append(svg("text", { x: 0, y: y + small / 2 + 4, class: "lane" }, `Urgent ${i + 1}`));
    for (const [woke, started, ended] of bars) {
      const start = started ?? trace.span, wait = start - woke;
      longest = Math.max(longest, wait);
      bar(woke, start, y + 1.5, small - 3, "wait", `${wait.toFixed(2)} ms${started == null ? " or more" : ""}|Urgent program ${i + 1} waits for a CPU`);
      if (started != null) bar(started, ended ?? trace.span, y + 1.5, small - 3, "urgent", `${((ended ?? trace.span) - started).toFixed(2)} ms|Urgent program ${i + 1} runs`);
    }
  });
  box.replaceChildren(chart);
  $("trace-note").textContent = `${label(trace.sched)}: longest wait ${longest.toFixed(longest < 1 ? 2 : 1)} ms`;
}

function drawHistory() {
  const box = $("history"), width = box.clientWidth, height = box.clientHeight;
  if (!width || !height) return;
  const shown = live.latency.slice(-60);
  const left = 30, bottom = 4, top = 20, step = (width - left) / 60;
  const highest = Math.max(4, ...shown.map(x => x.p99 / 1000));
  const limit = [5, 10, 25, 50, 100, 250, 1000].find(value => value >= highest) ?? highest;
  const y = value => top + (1 - value / limit) * (height - top - bottom);
  const chart = svg("svg", { width, height, role: "img", "aria-label": "P99 delay of the last 60 seconds" });

  // One band per scheduler, so a switch is visible.
  let start = 0;
  const first = 60 - shown.length;
  shown.forEach((x, i) => {
    if (i + 1 < shown.length && shown[i + 1].sched === x.sched) return;
    const from = left + (first + start) * step, to = left + (first + i + 1) * step;
    chart.append(svg("rect", { x: from, y: 0, width: Math.max(1, to - from - 2), height: height - bottom, class: x.sched === "eevdf" ? "band" : "band ours" }));
    const name = to - from > 90 ? label(x.sched) : to - from > 24 ? VERSIONS[x.sched]?.tag ?? (to - from > 40 ? "Linux" : "") : "";
    chart.append(svg("text", { x: from + 6, y: 14, class: "band-name" }, name));
    start = i + 1;
  });
  for (const value of [0, limit / 2, limit])
    chart.append(svg("line", { x1: left, x2: width, y1: y(value), y2: y(value), class: "grid" }),
      svg("text", { x: left - 6, y: y(value) + 4, class: "axis", "text-anchor": "end" }, String(value)));
  shown.forEach((x, i) => {
    const at = left + (first + i) * step;
    chart.append(svg("rect", { x: at + 1, y: y(x.p99 / 1000), width: Math.max(1, step - 3), height: Math.max(1.5, y(0) - y(x.p99 / 1000)), rx: 1.5, class: x.mixed ? "k-wait mixed" : "k-wait" }),
      svg("rect", { x: at, y: top, width: step, height: height - top - bottom, class: "hit",
        "data-tip": `P99 ${ms(x.p99)} ms|P50 ${ms(x.p50)} ms, worst ${ms(x.max)} ms|${label(x.sched)}${x.flood ? ", flooded" : ""}${x.load ? "" : ", no heavy jobs"}${x.mixed ? ", switched in this second" : ""}` }));
  });
  box.replaceChildren(chart);
}

// ---- Buttons ---------------------------------------------------------------

$("do-unplug").addEventListener("click", () => act({ cmd: "unplug" }));
$("do-crash").addEventListener("click", () => act({ cmd: "crash" }));
$("do-flood").addEventListener("click", () => act({ cmd: "flood" }));
$("do-load").addEventListener("change", event => act({ cmd: "load", on: event.target.checked }));
