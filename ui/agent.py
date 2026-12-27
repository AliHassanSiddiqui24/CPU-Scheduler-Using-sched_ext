"""Runs as root INSIDE the test machine (Ubuntu, Linux 7.0).

It carries out what the web page asks for (plug a scheduler in, pull it out,
start the heavy jobs) and reports what the kernel really does. It talks to
server.py through stdin and stdout, one JSON object per line.
"""
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time

BIN = "/tmp/out"
SCX = "/sys/kernel/sched_ext"
TRACE = "/sys/kernel/tracing/instances/ui"
MODES = ("fifo", "naive", "llc", "adaptive")
NCPU = os.cpu_count()
WINDOW_MS = 60.0

out_lock = threading.Lock()


def send(event, /, **data):
    data.update(type=event, t=round(time.monotonic(), 3))
    with out_lock:
        sys.stdout.write(json.dumps(data, separators=(",", ":")) + "\n")
        sys.stdout.flush()


def read(path, default=""):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return default


def write(path, text):
    with open(path, "w") as f:
        f.write(text)


def console(kind, text):
    """kind: cmd = a command we ran, out = its output, kernel = kernel log"""
    send("console", kind=kind, text=text)


# ---- The scheduler ---------------------------------------------------------

class Scheduler:
    """The sched_ctl process that keeps our scheduler plugged in."""

    def __init__(self):
        self.proc = None
        self.mode = None
        self.asked_to_stop = False
        self.reader = None

    def plug(self, mode):
        if mode not in MODES:
            return
        if self.proc:
            self.unplug()
        self.mode, self.asked_to_stop = mode, False
        console("cmd", f"sudo ./build/sched_ctl -m {mode}")
        send("plugging", mode=mode)
        self.proc = subprocess.Popen([f"{BIN}/sched_ctl", "-m", mode], text=True,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.reader = threading.Thread(target=self._read, args=(self.proc, mode), daemon=True)
        self.reader.start()

    def _read(self, proc, mode):
        reason = ""
        for line in proc.stdout:
            line = line.rstrip()
            numbers = re.findall(r"-?\d+", line)
            if line.count("|") == 3 and len(numbers) == 10:
                keys = ("wait_p50", "wait_p99", "batch_p50", "batch_p99", "guard",
                        "direct", "queued", "stolen", "preempt", "kthread")
                send("ctl", mode=mode, **dict(zip(keys, map(int, numbers))))
            elif line.startswith(("Loaded:", "Attached:")):
                console("out", line)
                send("loaded" if line.startswith("Loaded") else "attached", mode=mode, text=line)
            elif line.startswith(("EXIT:", "Scheduler O")):
                console("out", line)
                if line.startswith("EXIT:"):
                    reason = line[5:].strip()
        code = proc.wait()
        if self.proc is proc:
            self.proc = self.mode = None
        # By whom was it removed: us, a crash of sched_ctl, or the kernel?
        how = "killed" if code < 0 else "asked" if self.asked_to_stop else "kernel"
        send("unplugged", mode=mode, how=how, reason=reason)

    def unplug(self, crash=False):
        proc = self.proc
        if not proc:
            return
        self.asked_to_stop = True
        console("cmd", "sudo kill -9 $(pidof sched_ctl)" if crash else "Ctrl+C")
        proc.send_signal(signal.SIGKILL if crash else signal.SIGINT)
        self.reader.join(timeout=10)


# ---- Background work -------------------------------------------------------

class Load:
    """Twice as many heavy jobs as CPUs, like a big compile."""

    def __init__(self):
        self.proc = None
        self.flooding = False

    def set(self, on):
        if on and not self.proc:
            console("cmd", f"stress-ng --cpu {NCPU * 2} --cpu-method matrixprod")
            self.proc = subprocess.Popen(
                ["stress-ng", "--cpu", str(NCPU * 2), "--cpu-method", "matrixprod", "-t", "0"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        elif not on and self.proc:
            console("cmd", "pkill stress-ng")
            self.proc.terminate()
            self.proc.wait()
            self.proc = None
        send("load", on=bool(self.proc), jobs=NCPU * 2)

    def flood(self):
        """More urgent work than the CPUs can do. Strict priority starves."""
        if self.flooding:
            return
        self.flooding = True

        def run():
            threads, seconds = NCPU * 20, 14
            console("cmd", f"latmon -t {threads} -p 5000 -w 500 -d {seconds}")
            send("flood", on=True, threads=threads, seconds=seconds)
            subprocess.run([f"{BIN}/latmon", "-c", "-t", str(threads), "-p", "5000", "-w", "500",
                            "-d", str(seconds)], stdout=subprocess.DEVNULL)
            self.flooding = False
            send("flood", on=False)

        threading.Thread(target=run, daemon=True).start()


# ---- Measuring -------------------------------------------------------------

def watch_latency(proc):
    for line in proc.stdout:
        try:
            n, p50, p95, p99, worst = map(float, line.split(","))
        except ValueError:
            continue
        send("latency", n=int(n), p50=p50, p95=p95, p99=p99, max=worst,
             sched=scheduler.mode or "eevdf", load=bool(load.proc), flood=load.flooding)


def watch_kernel_log():
    fd = os.open("/dev/kmsg", os.O_RDONLY)
    while True:
        try:
            record = os.read(fd, 8192).decode(errors="replace")
        except BrokenPipeError:         # old records were overwritten
            continue
        head, _, text = record.partition(";")
        text = text.split("\n")[0]
        if "sched_ext" in text and "enabled" in text or "sched_ext" in text and "disabled" in text:
            seconds = int(head.split(",")[2]) / 1e6
            console("kernel", f"[{seconds:.3f}] {text}")


def watch_state():
    """The kernel's own answer to "which scheduler is active?"."""
    last = None
    while True:
        now = (read(f"{SCX}/state"), read(f"{SCX}/root/ops"))
        if now != last:
            send("state", state=now[0], ops=now[1])
            last = now
        time.sleep(0.1)


def watch_programs():
    """Which of our functions are in the kernel, and how often they run."""
    while True:
        programs = []
        if scheduler.proc:
            result = subprocess.run(["bpftool", "prog", "show", "-j"], capture_output=True, text=True)
            try:
                programs = [{"name": p["name"].removeprefix("adaptive_"),
                             "instructions": p["bytes_xlated"] // 8,
                             "runs": p.get("run_cnt", 0), "ns": p.get("run_time_ns", 0)}
                            for p in json.loads(result.stdout or "[]")
                            if p.get("name", "").startswith("adaptive_")]
            except (ValueError, KeyError):
                pass
        send("programs", list=programs)
        time.sleep(1)


EVENT = re.compile(r"\[(\d+)\]\s+\S+\s+([\d.]+): (sched_\w+): (.*)")
SWITCH = re.compile(r"prev_comm=(.*) prev_pid=(\d+) prev_prio=\d+ prev_state=(\S+) ==> "
                    r"next_comm=(.*) next_pid=(\d+)")


def kind_of(name):
    return "urgent" if name == "latmon" else "batch" if name.startswith("stress-ng") else "other"


def parse_trace(text, tids):
    """Turn kernel trace lines into bars.

    cpus[c]   = [start, end, kind]      what ran on CPU c
    urgent[i] = [woke, started, ended]  wakeups of our i-th urgent program;
                started or ended is null if it lies after the window
    """
    events = [(int(m[1]), float(m[2]) * 1000, m[3], m[4]) for m in EVENT.finditer(text)]
    if not events:
        return None
    zero = events[0][1]
    cpus = [[] for _ in range(NCPU)]
    running = [None] * NCPU                 # (start, kind) per CPU
    seen = [False] * NCPU
    urgent = {tid: [] for tid in tids}
    for cpu, at, name, rest in events:
        at -= zero
        if at > WINDOW_MS:
            break
        if name == "sched_wakeup":
            pid = re.search(r" pid=(\d+)", rest)
            row = urgent.get(int(pid[1])) if pid else None
            if row is not None and (not row or row[-1][2] is not None):
                row.append([at, None, None])
            continue
        m = SWITCH.search(rest)
        if not m:
            continue
        prev, prev_pid, state, nxt, next_pid = m[1], int(m[2]), m[3], m[4], int(m[5])
        if not seen[cpu]:
            seen[cpu] = True
            if prev_pid:
                running[cpu] = (0.0, kind_of(prev))
        if running[cpu]:
            cpus[cpu].append([running[cpu][0], at, running[cpu][1]])
        running[cpu] = (at, kind_of(nxt)) if next_pid else None
        row = urgent.get(next_pid)
        if row and row[-1][1] is None:
            row[-1][1] = at
        row = urgent.get(prev_pid)
        if row and row[-1][1] is not None and row[-1][2] is None:
            row[-1][2] = at
            if state.startswith("R"):       # interrupted: it waits again
                row.append([at, None, None])
    for cpu in range(NCPU):
        if running[cpu]:
            cpus[cpu].append([running[cpu][0], WINDOW_MS, running[cpu][1]])

    def short(bar):
        return [round(x, 3) if isinstance(x, float) else x for x in bar]
    return {"span": WINDOW_MS, "cpus": [[short(b) for b in c] for c in cpus],
            "urgent": [[short(b) for b in urgent[t]] for t in tids]}


def watch_cpus(latmon_pid):
    """Every 2 seconds record what each CPU does for a moment."""
    time.sleep(1)
    tids = sorted(int(t) for t in os.listdir(f"/proc/{latmon_pid}/task") if int(t) != latmon_pid)
    os.makedirs(TRACE, exist_ok=True)
    write(f"{TRACE}/tracing_on", "0")
    write(f"{TRACE}/trace_clock", "mono")
    write(f"{TRACE}/events/sched/sched_wakeup/filter", 'comm == "latmon"')
    write(f"{TRACE}/events/sched/sched_switch/enable", "1")
    write(f"{TRACE}/events/sched/sched_wakeup/enable", "1")
    while True:
        sched = scheduler.mode or "eevdf"
        write(f"{TRACE}/trace", "")
        write(f"{TRACE}/tracing_on", "1")
        time.sleep(WINDOW_MS / 1000 + 0.01)
        write(f"{TRACE}/tracing_on", "0")
        picture = parse_trace(read(f"{TRACE}/trace"), tids)
        # Skip pictures taken while the scheduler was being changed.
        if picture and sched == (scheduler.mode or "eevdf"):
            send("trace", sched=sched, **picture)
        time.sleep(2)


# ---- Start -----------------------------------------------------------------

scheduler = Scheduler()
load = Load()


def main():
    # Reporting must keep working whatever our scheduler does to normal tasks,
    # so this program runs in the real-time class. Its children do not.
    os.sched_setscheduler(0, os.SCHED_RR | os.SCHED_RESET_ON_FORK, os.sched_param(1))
    write("/proc/sys/kernel/bpf_stats_enabled", "1")

    boot = [line for line in subprocess.run(["dmesg"], capture_output=True, text=True).stdout.split("\n")
            if re.search(r"Linux version|Command line|smpboot: CPU0|Memory:|sched_ext|Run /", line)]
    send("hello", kernel=os.uname().release, cpus=NCPU, uptime=float(read("/proc/uptime").split()[0]),
         model=re.search(r"model name\s*: (.*)", read("/proc/cpuinfo"))[1],
         scx=os.path.isdir(SCX), boot=[line[:170] for line in boot[:6]])

    latmon = subprocess.Popen([f"{BIN}/latmon", "-s", "-d", "36000"], text=True, stdout=subprocess.PIPE)
    for target, args in ((watch_latency, (latmon,)), (watch_kernel_log, ()), (watch_state, ()),
                         (watch_programs, ()), (watch_cpus, (latmon.pid,))):
        threading.Thread(target=target, args=args, daemon=True).start()
    load.set(True)

    actions = {
        "plug": lambda m: scheduler.plug(m.get("mode")),
        "unplug": lambda m: scheduler.unplug(),
        "crash": lambda m: scheduler.unplug(crash=True),
        "load": lambda m: load.set(bool(m.get("on"))),
        "flood": lambda m: load.flood(),
    }
    for line in sys.stdin:
        try:
            message = json.loads(line)
        except ValueError:
            continue
        action = actions.get(message.get("cmd"))
        if action:
            action(message)


if __name__ == "__main__":
    main()
