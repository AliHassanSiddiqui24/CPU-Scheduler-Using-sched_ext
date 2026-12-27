// Where the events come from: the real test machine or the recording of it.
// Both send the same events, so the pages do not know the difference.
"use strict";

const served = location.protocol.startsWith("http");
let stopSource = () => {};

function restart() {
  stopSource();
  handlers.down();
  document.body.classList.remove("offline");
}

// ---- Real machine ----------------------------------------------------------

function useLive() {
  restart();
  say("Connecting to the test machine…");
  showSource("live", "Live");
  const stream = new EventSource("/events");
  stream.onopen = () => showSource("live", "Live");
  stream.onmessage = message => handle(JSON.parse(message.data));
  stream.onerror = () => {
    showSource("live", "No connection");
    document.body.classList.add("offline");
    say("No connection to the test machine. Is the start-ui window still open? You can continue with the recording.", "bad");
  };
  act = async message => {
    try {
      const answer = await fetch("/action", { method: "POST", body: JSON.stringify(message) });
      if (!answer.ok) say("The test machine is still starting, try again in a few seconds.", "bad");
    } catch { say("The test machine does not answer.", "bad"); }
  };
  stopSource = () => stream.close();
}

// ---- Recording -------------------------------------------------------------

function useRecording() {
  restart();
  showSource("recording", `Recorded ${RECORDING.date}`);
  let timers = [];
  const clip = name => RECORDING.clips[name] ?? [];

  /** Play one clip after the other, then repeat the last one for ever. */
  function play(...names) {
    timers.forEach(clearTimeout);
    timers = [];
    const [name, ...rest] = names, events = clip(name);
    for (const [at, event] of events) timers.push(setTimeout(() => handle({ ...event }), at * 1000));
    timers.push(setTimeout(() => play(...rest.length ? rest : [steady()]), RECORDING.lengths[name] * 1000));
  }
  const steady = () => `steady/${live.sched ?? "eevdf"}/${live.load ? "load" : "idle"}`;

  RECORDING.intro.forEach(event => handle({ ...event }));
  play(steady());

  act = ({ cmd, mode, on }) => {
    if (live.flood) handle({ type: "flood", on: false });
    const now = live.sched;
    if (cmd === "plug") play(...now ? [`unplug/${now}`] : [], `plug/${mode}`);
    else if (cmd === "load") play(on ? "load/on" : "load/off");
    else if (cmd === "flood") play(`flood/${now ?? "eevdf"}`);
    else if (now) play(`${cmd}/${now}`);
  };
  stopSource = () => timers.forEach(clearTimeout);
}

// ---- Choice ----------------------------------------------------------------

function showSource(kind, words) {
  document.body.dataset.source = kind;
  $("source-text").textContent = words;
  $("use-live").setAttribute("aria-pressed", kind === "live");
  $("use-recording").setAttribute("aria-pressed", kind === "recording");
}
$("use-live").addEventListener("click", useLive);
$("use-recording").addEventListener("click", useRecording);
$("use-live").disabled = !served;
if (!served) $("use-live").title = "Start Docker Desktop, then double-click start-ui.cmd";
$("use-recording").disabled = !window.RECORDING;

openPage(location.hash.slice(1));
if (served) useLive(); else useRecording();
