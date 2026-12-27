// The pages "Inside Docker" and "Results".
"use strict";

// ---- The layers ------------------------------------------------------------

const LAYERS = [
  {
    name: "Your PC", detail: "Windows 11",
    text: ["The laptop itself. Of our project only the browser and the source files are here. A Linux scheduler cannot run in Windows, so everything else happens further inside."],
    facts: () => [["Processor", live.hello?.model ?? "–"]],
  },
  {
    name: "Docker's own Linux", detail: "WSL 2",
    text: ["Docker needs a Linux kernel. On Windows, Docker Desktop therefore starts a small hidden Linux machine. All containers on this PC share its one kernel.",
      "That kernel is version 6.6. sched_ext only came with 6.12, so our scheduler cannot be plugged in here. That is why there are more layers."],
    facts: () => [["Kernel (uname -r)", live.startup?.host_kernel ?? "–"], ["sched_ext", "not in this version"]],
  },
  {
    name: "Our container", detail: "osproject-ui",
    text: ["A container is a closed-off corner of that Linux with its own files, taken from our image: Ubuntu 26.04 with a compiler, QEMU and the test tools. It has no kernel of its own.",
      "server.py runs here. It compiles our code, starts the machine below and shows this page."],
    facts: () => [["Image", "osproject-testvm"], ["Our project folder", "visible as /proj, read-only"], ["Web page", "port 8765, only for this PC"]],
  },
  {
    name: "A virtual PC", detail: "QEMU with KVM",
    text: ["QEMU is a program that behaves like a whole computer, with CPUs and memory. KVM lets it use the real processor directly, so it is fast enough to measure.",
      "If our scheduler had a terrible bug, only this small computer would hang. Windows and Docker would not notice."],
    facts: () => [["CPUs", String(live.hello?.cpus ?? 4)], ["Memory", "1 GB"], ["Started with", "vng --run 7.0.0-43-generic"]],
  },
  {
    name: "Ubuntu's Linux kernel", detail: "7.0",
    text: ["The same kernel file that Ubuntu 26.04 installs on a normal PC. It has sched_ext switched on: this is the kernel we plug our scheduler into.",
      "Compare the two kernel versions: this proves that the project does not run on Docker's own kernel."],
    facts: () => [["Kernel (uname -r)", live.hello?.kernel ?? "–"], ["sched_ext", live.hello ? live.hello.scx ? "yes, /sys/kernel/sched_ext exists" : "missing" : "–"]],
  },
  {
    name: "Our scheduler", detail: "sched_ext",
    text: ["The compiled eBPF code, plugged into that kernel by sched_ctl. It stays there only as long as sched_ctl runs.",
      "Linux's EEVDF is always there too. It takes over the moment our code is removed."],
    facts: () => [["In charge now", label(live.sched)], ["Test load", live.load ? "8 heavy jobs, 8 urgent programs" : "8 urgent programs"]],
  },
];

let layer = 2;
const headers = [];
LAYERS.reduceRight((inside, item, i) => {
  const button = el("button", { type: "button", onclick: () => { layer = i; showLayer(); } }, el("b", {}, item.name), el("span", {}, item.detail));
  headers[i] = button;
  const box = el("div", { class: `nest n${i}` }, button, inside);
  if (i === 0) $("nest").append(box);
  return box;
}, null);

function showLayer() {
  const item = LAYERS[layer];
  headers.forEach((button, i) => button.setAttribute("aria-pressed", i === layer));
  $("layer").replaceChildren(el("h2", {}, item.name), ...item.text.map(words => el("p", {}, words)),
    el("dl", { class: "proofs" }, ...item.facts().map(([name, value]) => el("div", {}, el("dt", {}, name), el("dd", {}, value)))));
}

const ROUTE = [
  ["Browser", "You click V3. The page sends one small message."],
  ["server.py", "In the container. Checks the message and passes it on."],
  ["agent.py", "In the virtual PC. Runs sudo ./build/sched_ctl -m adaptive."],
  ["sched_ctl", "Hands our compiled code to the kernel."],
  ["Kernel", "The verifier checks it, then it is in charge."],
  ["Back to you", "Kernel messages and measurements return the same way."],
];
$("route").append(...ROUTE.map(([name, words]) => el("li", {}, el("b", {}, name), words)));

// ---- The image -------------------------------------------------------------

const IMAGE = [   // sizes: docker history osproject-testvm
  ["FROM ubuntu:26.04", 117, "Ubuntu's basic files: shell, libraries, apt. No kernel."],
  ["RUN apt-get install …", 1440, "The big step: Ubuntu's 7.0 kernel as files, QEMU, the clang compiler, libbpf, bpftool and the load generator stress-ng."],
  ["RUN apt-get install zstd", 3, "A small unpacker, needed for the next step."],
  ["RUN extract_btf.py …", 7, "Takes the kernel's own description of its data types (BTF) out of the kernel file. Our code is compiled against it."],
];
const imageTotal = IMAGE.reduce((sum, [, size]) => sum + size, 0);
const inMB = size => size >= 1000 ? `${(size / 1000).toFixed(2)} GB` : `${size} MB`;
$("image").append(...IMAGE.map(([line, size, words]) => el("div", { class: "layer-row" }, el("code", {}, line),
  el("span", { class: "meter" }, el("i", { style: `width:${Math.max(0.4, size / imageTotal * 100)}%` })), el("b", {}, inMB(size)), el("p", {}, words))),
  el("p", { class: "muted" }, `Together ${inMB(imageTotal)}. This is needed once per PC. After that, a start takes seconds.`));

const STEP_NAMES = { compile: "Compile our code", boot: "Boot the virtual PC with Linux 7.0" };

function showStartup() {
  const steps = live.startup?.steps ?? [], total = steps.reduce((sum, s) => sum + s.seconds, 0);
  $("boot-text").textContent = live.ready
    ? `From the start of the container to a running Linux 7.0: ${total.toFixed(1)} seconds. ${document.body.dataset.source === "recording" ? "Measured when the recording was made." : "Measured just now, at this start."}`
    : "The machine is starting right now.";
  let before = 0;
  $("boot").replaceChildren(...steps.map(({ name, seconds }) => {
    const row = el("div", { class: "boot-row" }, el("span", {}, STEP_NAMES[name] ?? name),
      el("span", { class: "meter" }, el("i", { style: `margin-left:${before / total * 100}%;width:${Math.max(0.4, seconds / total * 100)}%` })),
      el("b", {}, seconds < 0.05 ? "already done" : `${seconds.toFixed(1)} s`));
    before += seconds;
    return row;
  }));
  $("boot-log").textContent = (live.hello?.boot ?? []).join("\n");
  showLayer();
}

$("words").append(...[
  ["Image", "The frozen recipe result. Ours is called osproject-testvm.", "docker history osproject-testvm"],
  ["Container", "A running copy of the image. Ours is called osproject-ui and is deleted when it stops.", "docker ps"],
  ["Volume", "A folder that survives. osproject-build keeps the compiled programs, so the next start is faster.", "docker volume ls"],
  ["Mount", "A window to a Windows folder. Our project folder appears inside as /proj, and the container may only read it.", "docker inspect osproject-ui"],
].map(([word, words, command]) => el("div", {}, el("dt", {}, word), el("dd", {}, words, el("code", {}, command)))));

// ---- Results ---------------------------------------------------------------

const CONFIGS = [["eevdf", "Linux default (EEVDF)"], ["eevdf-nice", "Linux, heavy jobs at nice 19"], ["naive", "V1 Naive"], ["llc", "V2 Per-L3 queues"], ["adaptive", "V3 Adaptive"]];
const RESULTS = [
  ["wake_p99", "Delay in bad cases (P99)", "Shorter is better. This is the lag you feel.", "k-wait", v => `${ms(v)} ms`],
  ["wake_p50", "Delay in the usual case (P50)", "Shorter is better. Here Linux is ahead of us.", "k-wait", v => `${ms(v)} ms`],
  ["batch_ops", "Work done by the heavy jobs", "Longer is better. V3 costs them about 2%, less than the runs differ among themselves.", "k-batch", v => `${Math.round(v).toLocaleString("en")}/s`],
  ["hackbench_s", "Many tiny messages (hackbench)", "Shorter is better. All five are close, the runs overlap.", "k-batch", v => `${v.toFixed(2)} s`],
];

$("bench-note").textContent = `Five runs each, bars show the median and the thin line shows the lowest and highest run. Machine: ${BENCH.machine}.`;
for (const [key, title, hint, kind, show] of RESULTS) {
  const highest = Math.max(...CONFIGS.flatMap(([config]) => BENCH.configs[config][key]));
  $("bench").append(el("section", { class: "panel" }, el("h3", {}, title), el("p", { class: "muted" }, hint),
    ...CONFIGS.map(([config, name]) => {
      const runs = BENCH.configs[config][key], low = Math.min(...runs), high = Math.max(...runs), mid = median(runs);
      const at = value => value / highest * 100;
      return el("div", { class: config === "adaptive" ? "bench-row ours" : "bench-row", "data-tip": `${show(mid)}|${name}|lowest ${show(low)}, highest ${show(high)}` },
        el("span", {}, name), el("span", { class: "plot" }, el("i", { class: kind, style: `width:${at(mid)}%` }),
          el("u", { style: `left:${at(low)}%;width:${at(high) - at(low)}%` })), el("b", {}, show(mid)));
    })));
}
$("bench-table").append(el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Median (lowest to highest)"), ...CONFIGS.map(([, name]) => el("th", { scope: "col" }, name)))),
  el("tbody", {}, ...RESULTS.map(([key, title, , , show]) => el("tr", {}, el("th", { scope: "row" }, title), ...CONFIGS.map(([config]) => {
    const runs = BENCH.configs[config][key];
    return el("td", {}, el("b", {}, show(median(runs))), ` (${show(Math.min(...runs))} to ${show(Math.max(...runs))})`);
  }))))));
showStartup();
