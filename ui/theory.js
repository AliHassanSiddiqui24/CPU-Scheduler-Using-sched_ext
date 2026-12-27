// "How it works": the journey of one urgent program, step by step, for each
// version. The scene is an example; the code next to it is our real code.
"use strict";

const THEORY = [
  {
    name: "Wake up", title: "A program wakes up",
    text: () => "You press a key, so the text editor (U) must run now. The kernel calls our runnable() function. It only writes down the time, so that we can later see how long U had to wait.",
    code: "runnable",
  },
  {
    name: "Find a CPU", title: "Is any CPU free?",
    text: v => "The kernel calls select_cpu(). A free CPU would take U at once. Here all four are busy, so U must join a queue. " + (v === "naive"
      ? "V1 takes the old CPU or any free one. It does not know which CPUs share a cache."
      : `${VERSIONS[v].tag} asks the kernel's helper, which prefers CPUs that share the L3 cache with the old one, because U's data may still be there.`),
    code: v => v === "naive" ? "pick_naive" : "pick_llc",
  },
  {
    name: "Urgent or heavy?", title: "Is this task urgent?",
    text: () => "Nobody tells us which program is urgent. We look at what it did before. U runs for 0.5 ms and then sleeps again, and it uses 9% of a CPU. Both are under our limits (2 ms and 50%), so U counts as urgent. A video encoder would fail both tests.",
    code: "interactive",
  },
  {
    name: "Join the queue", title: "Where does it stand in the queue?",
    text: v => v === "naive"
      ? "V1 has two queues. U goes into the VIP queue. The rule is simple: as long as somebody is in the VIP queue, the normal queue gets nothing. That is also its danger."
      : "There is one queue, sorted by deadline. Deadline = CPU time already used + time asked for. U slept and asks for only 0.5 ms, so it lands in front. A heavy job's deadline stays fixed while everybody else's moves on, so its turn always comes.",
    code: v => v === "naive" ? "enqueue_naive" : "deadline",
  },
  {
    name: "Interrupt?", title: "Do we interrupt a heavy job?",
    text: v => v === "adaptive"
      ? "Yes, this is new in V3. try_preempt() looks at every CPU. A job that has only just started is left alone (the guard). Of the others it stops the one with the latest deadline, here the job on CPU 2. Without the guard, CPUs would do nothing but interrupt each other."
      : v === "naive"
        ? "No. V1 is first in line, but it waits politely until some heavy job has used up its turn. A turn is 20 ms here, so U can wait up to 20 ms. You would feel that as lag."
        : "No. V2 also waits for a turn to end, but its turns are 5 ms instead of 20 ms. So the worst wait is about 5 ms.",
    code: v => v === "adaptive" ? "preempt" : "slice",
  },
  {
    name: "Get the CPU", title: "A CPU asks for its next task",
    text: v => v === "naive"
      ? "When a turn ends, the CPU calls dispatch(). It looks into the VIP queue first and finds U. In our benchmark the P99 delay of V1 was 19.9 ms."
      : v === "llc"
        ? "When a turn ends, the CPU calls dispatch() and takes the first task of its own queue: U. In our benchmark the P99 delay of V2 was 5.7 ms."
        : "CPU 2 is free now and calls dispatch(). The first task in the queue is U, so it starts almost at once. The interrupted job goes back into the queue. In our benchmark the P99 delay of V3 was 0.8 ms.",
    code: v => v === "naive" ? "dispatch_naive" : "dispatch_llc",
  },
  {
    name: "Run and measure", title: "We measure what it did",
    text: () => "U runs for 0.5 ms and goes back to sleep. The kernel calls stopping(). We add up the time used and update the average: three quarters old, one quarter new. That is how a program that changes its behaviour is noticed after a few rounds.",
    code: "average",
  },
  {
    name: "Tune", title: "The scheduler tunes itself",
    text: v => v === "adaptive"
      ? "Once per second sched_ctl reads the measured P99. Above the target of 0.5 ms it lowers the guard, so we interrupt sooner. Far below the target it raises the guard, so heavy jobs are left in peace. Watch \"Guard\" on the Live page: it moves."
      : `${VERSIONS[v].tag} has no such step. Its numbers are fixed in the code, whatever the machine is doing. Select V3 to see the difference.`,
    code: "tune",
  },
];

// ---- Scene: a drawing of 760 x 430 units -----------------------------------

const scene = {};

function text(x, y, words, cls, anchor = "start") {
  return svg("text", { x, y, class: cls, "text-anchor": anchor }, words);
}

function token(name, kind) {
  const deadline = text(28, 60, "", "s-deadline", "middle");
  const group = svg("g", { class: `token ${kind}` },
    svg("rect", { width: 56, height: 42, rx: 7 }), text(28, 28, name, "s-token", "middle"), deadline);
  group.show = (x, y, due = "") => {
    group.style.transform = `translate(${x}px, ${y}px)`;
    deadline.textContent = due;
  };
  return group;
}

function makeScene() {
  scene.queues = svg("g", {});
  scene.notes = svg("g", {});
  scene.cpus = [0, 1, 2, 3].map(i => {
    const state = text(80, 118, "", "s-note", "middle");
    const progress = svg("rect", { x: 12, y: 88, height: 6, rx: 3, class: "s-done" });
    const box = svg("g", { class: "s-cpu", transform: `translate(${16 + i * 184}, 296)` },
      svg("rect", { width: 160, height: 128, rx: 10 }), text(12, 22, `CPU ${i}`, "s-title"),
      svg("rect", { x: 12, y: 88, width: 136, height: 6, rx: 3, class: "s-turn" }), progress, state);
    return { box, state, progress };
  });
  scene.heavy = ["A", "B", "C", "D", "E", "F", "G", "H"].map(name => token(name, "heavy"));
  scene.urgent = token("U", "urgent");
  $("scene").append(svg("svg", { viewBox: "0 0 760 430", role: "img", "aria-label": "Tasks, queue and CPUs at this step" },
    svg("rect", { x: 16, y: 8, width: 160, height: 76, rx: 10, class: "s-sleep" }), text(28, 28, "Sleeping", "s-title"),
    scene.queues, ...scene.cpus.map(cpu => cpu.box), scene.notes, ...scene.heavy, scene.urgent));
}

const CPU_X = i => 16 + i * 184 + 52, CPU_Y = 330, QUEUE_Y = 166;

function drawScene(step, version) {
  const naive = version === "naive", adaptive = version === "adaptive";
  const winner = adaptive ? 2 : 1;                   // the CPU that U gets
  const deadlines = naive ? ["", "", "", ""] : ["104", "105", "106", "107"];
  const queued = step === 3 || step === 4, onCpu = step === 5 || step === 6;

  // Queues
  const queue = (x, width, title, hint) => scene.queues.append(
    svg("rect", { x, y: QUEUE_Y - 40, width, height: 112, rx: 10, class: "s-queue" }),
    text(x + 12, QUEUE_Y - 18, title, "s-title"), text(x + width - 12, QUEUE_Y - 18, hint, "s-note", "end"));
  scene.queues.replaceChildren();
  if (naive) {
    queue(16, 252, "VIP queue", "always first");
    queue(284, 444, "Normal queue", "only if VIP is empty");
  } else queue(16, 712, "One queue per L3 group", "smallest deadline runs first");

  // Heavy jobs: A to D on the CPUs, E to H waiting. The one that U replaces joins the queue.
  const slot = i => naive ? 300 + i * 84 : 32 + i * 84;
  const shift = !naive && queued ? 1 : 0;
  scene.heavy.forEach((job, i) => {
    if (i < 4 && !(onCpu && i === winner)) job.show(CPU_X(i), CPU_Y);
    else if (i < 4) job.show(slot(4), QUEUE_Y, naive ? "" : adaptive ? "112.5" : "112");
    else job.show(slot(i - 4 + shift), QUEUE_Y, deadlines[i - 4]);
    job.classList.toggle("victim", adaptive && step === 4 && i === winner);
  });

  // The urgent task
  const spots = [[104, 34], [352, 34], [352, 34], [32, QUEUE_Y], [32, QUEUE_Y], [CPU_X(winner), CPU_Y], [CPU_X(winner), CPU_Y], [104, 34]];
  scene.urgent.show(...spots[step], queued && !naive ? "90.5" : "");

  // What each CPU says
  const turn = naive ? 20 : 5;
  const ran = naive ? [6, 17, 11, 2] : [1.5, 4.2, 2.5, 0.4];
  scene.cpus.forEach(({ box, state, progress }, i) => {
    let words = `ran ${ran[i]} of ${turn} ms`, share = ran[i] / turn;
    if (step === 1) words = "busy";
    if (adaptive && step === 4) words = ["due 106: not the latest", "due 107: not the latest", "due 110: interrupt", "only ran 0.4 ms: guard"][i];
    if (onCpu && i === winner) { words = step === 5 ? "starts U" : "U ran 0.5 ms"; share = step === 5 ? 0.03 : 0.25; }
    state.textContent = words;
    progress.setAttribute("width", Math.max(4, 136 * share));
    box.classList.toggle("chosen", (step === 5 || step === 6 || (adaptive && step === 4)) && i === winner);
  });

  // Notes beside the drawing
  const notes = {
    0: [[196, 40, "A key press wakes U."], [196, 60, "The clock of its waiting time starts."]],
    1: [[424, 40, "Four CPUs, all busy."], [424, 60, "U has to queue."]],
    2: [[424, 32, "usual run: 0.5 ms, limit 2 ms"], [424, 52, "CPU use: 9%, limit 50%"], [424, 72, "Result: urgent"]],
    3: naive ? [[196, 40, "U is alone in the VIP queue,"], [196, 60, "E to H wait in the normal one."]]
             : [[196, 40, "Now it is 100. U slept, so it starts at 90."], [196, 60, "90 + 0.5 = deadline 90.5: the front."]],
    4: adaptive ? [[196, 40, "Guard: a job may run 1 ms undisturbed."], [196, 60, "Latest deadline loses: CPU 2."]]
                : [[196, 40, "Nobody is interrupted."], [196, 60, `U waits until a turn of ${turn} ms is over.`]],
    5: [[196, 40, naive ? "U waited until B's 20 ms turn was over." : adaptive ? "U waited well under 1 ms." : "U waited until B's 5 ms turn was over."]],
    6: [[196, 40, "new average = 3/4 old + 1/4 new"], [196, 60, "The next decision uses this number."]],
    7: adaptive ? [[196, 40, "P99 0.64 ms, target 0.50 ms: too slow"], [196, 60, "Guard 1.00 ms becomes 0.75 ms"]]
                : [[196, 40, "No tuning in this version."]],
  }[step];
  scene.notes.replaceChildren(...notes.map(([x, y, words]) => text(x, y, words, "s-say")));
}

// ---- Page ------------------------------------------------------------------

let step = 0, version = "adaptive";

for (const [mode, { tag, name }] of Object.entries(VERSIONS))
  $("versions").append(el("button", { type: "button", "data-mode": mode, onclick: () => { version = mode; showStep(); } }, el("b", {}, tag), ` ${name}`));
THEORY.forEach((lesson, i) => $("steps").append(el("li", {},
  el("button", { type: "button", onclick: () => { step = i; showStep(); } }, el("b", {}, String(i + 1)), lesson.name))));

function showStep() {
  const lesson = THEORY[step];
  const code = CODE[typeof lesson.code === "function" ? lesson.code(version) : lesson.code];
  $("step-title").textContent = lesson.title;
  $("step-text").textContent = lesson.text(version);
  $("code-file").textContent = `${code.file}, line ${code.line}`;
  const lines = code.text.split("\n"), indent = Math.min(...lines.filter(line => line.trim()).map(line => line.search(/\S/)));
  $("code").replaceChildren(...lines.map((line, i) => el("span", { "data-line": code.line + i }, line.slice(indent).replace(/^ +/, gap => gap.slice(gap.length / 2)) + "\n")));
  $("code").scrollTop = 0;
  [...$("steps").children].forEach((item, i) => item.firstChild.setAttribute("aria-current", i === step ? "step" : "false"));
  for (const button of $("versions").children) button.setAttribute("aria-pressed", button.dataset.mode === version);
  $("prev").disabled = step === 0;
  $("next").textContent = step === THEORY.length - 1 ? "Start again" : "Next step";
  drawScene(step, version);
}

function move(by) {
  step = (step + by + THEORY.length) % THEORY.length;
  showStep();
}
$("prev").addEventListener("click", () => move(-1));
$("next").addEventListener("click", () => move(1));
addEventListener("keydown", event => {
  if (document.body.dataset.page !== "theory") return;
  if (event.key === "ArrowRight") move(1);
  if (event.key === "ArrowLeft" && step > 0) move(-1);
});

makeScene();
showStep();
