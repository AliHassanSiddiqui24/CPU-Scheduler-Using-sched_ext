# Design and Evaluation of an Adaptive, Workload-Aware Linux CPU Scheduler Using sched_ext and eBPF

Operating Systems Lab, Department of Computer Science, UET Lahore
Ali Hassan Siddiqui (2024-CS-5), Muhammad Usman (2024-CS-15)
Supervisor: Dr Hafsa Nadeem

## 1. Summary

We built a CPU scheduler that plugs into a running Linux 7.0 kernel, recognises interactive tasks by their behaviour and runs them ahead of batch jobs. In a virtual machine with 4 CPUs and 8 heavy background jobs:

- The P99 wakeup delay of interactive tasks fell from 3.2 ms under Linux's default scheduler to 0.8 ms (median of five trials). schbench, an independent tool, showed a drop from 1.0 ms to 0.1 ms.
- Batch throughput was 2% lower, which is within the variation between trials.
- Running the batch jobs at `nice 19` under the default scheduler achieved 1.3 ms. This simple method captures much of the gain, but someone has to know and label the batch jobs.
- Our two simpler versions were worse than the default scheduler on the main latency test. Virtual deadlines alone were not enough; preemption made the difference.

## 2. Problem

Interactive programs need the CPU for a very short time but need it at once. Batch jobs need a lot of CPU but do not mind waiting a little. When batch jobs occupy every core, an interactive task that wakes up has to wait for one of them to stop. Users notice the worst of these waits, so we look at the 99th percentile (P99) and not only at the median.

Linux's default scheduler, EEVDF, shares the CPU fairly and does not know which tasks are urgent. An administrator can tell it with `nice`, but has to do so by hand for each program. Our question is whether a scheduler can find out by itself, and what that costs.

## 3. Design

### 3.1 Parts

| Part | File | Runs in |
|---|---|---|
| Scheduling policy | `src/sched_adaptive.bpf.c` | kernel, as verified eBPF |
| Control program | `src/sched_ctl.c` | user space |
| Latency meter | `bench/latmon.c` | user space |
| Presentation page | `ui/` | browser, container and virtual machine |

The two halves communicate through eBPF maps. `sched_ctl` writes the CPU layout and settings; the kernel side writes counters and waiting-time histograms.

The presentation page is a view on the real system, not a simulation. `ui/server.py` boots Ubuntu's 7.0 kernel with QEMU inside a Docker container. `ui/agent.py` runs in that machine, starts and stops `sched_ctl` when a button is pressed, and reports the kernel's own data: its log, the state in `/sys/kernel/sched_ext`, call counts from `bpftool`, and scheduling events from tracefs. Without Docker the page replays a recorded run and says so.

### 3.2 Four modes in one program

All versions are in the same source file and are selected with `-m`. The measurement code is therefore identical and only the policy differs.

| Mode | Queues | Order | Preemption |
|---|---|---|---|
| `fifo` | 1 global | first come, first served | no |
| `naive` (V1) | 2 global: urgent and batch | urgent queue always first | no |
| `llc` (V2) | 1 per L3 cache, with work stealing | virtual deadline | no |
| `adaptive` (V3) | as V2 | virtual deadline | yes, with a self-tuning guard |

V3 additionally sends urgent tasks to idle Performance cores first on processors that mix P-cores and E-cores.

### 3.3 Recognising interactive tasks

A task counts as interactive if both are true:

- the CPU time it uses between two sleeps averages less than 2 ms, and
- it used less than 50% of a CPU recently, measured over 100 ms windows.

The second rule stops I/O-heavy batch jobs, which also sleep often, from passing as interactive. Averages use integer arithmetic, `(3 * old + new) >> 2`, because eBPF does not allow floating point.

### 3.4 Virtual deadlines and starvation

Each task has a virtual runtime: CPU time used, divided by its priority weight. Its deadline is that value plus the time it is asking for. The queue is sorted by deadline. Interactive tasks ask for little and land near the front.

The deadline of a waiting task is fixed, while the virtual runtime of tasks that run keeps growing. A waiting batch task therefore reaches the front after a limited time. A task that slept for long may be placed at most 10 ms before the current virtual time, so sleeping cannot be saved up as unlimited priority.

### 3.5 Preemption without interrupt storms

When an urgent task wakes and all CPUs are busy, V3 interrupts the batch task with the latest deadline, provided that

1. it has already run for the guard time, and
2. its deadline is later than the urgent task's by at least 1 ms.

If no CPU qualifies at that moment, the scheduler tick (about every millisecond) checks again.

`sched_ctl` adjusts the guard once per second between 0.1 and 4 ms. If the P99 wait of interactive tasks is above the target (default 500 µs), the guard shrinks by a quarter. If it is below half the target, the guard grows by a quarter.

### 3.6 Safety

- The eBPF verifier rejects unsafe code before it runs.
- The watchdog removes the scheduler if a runnable task waits longer than 5 s (the kernel's maximum is 30 s).
- If `sched_ctl` dies, the kernel detaches the scheduler and returns to EEVDF.
- Kernel threads bound to one CPU skip the policy and go straight to that CPU.

These mechanisms protect against mistakes in our policy. They do not rule out bugs in the kernel itself.

## 4. Problems we met

**Verifier rejection.** `running()` indexed an array by CPU number after checking the bounds. The compiler moved the check away from the access, so the verifier could no longer prove it safe ("invalid access to map value"). We replaced the array with an eBPF map, whose lookup function checks the bounds itself.

**Tuning the wrong setting.** The first feedback loop shortened the batch time slice when latency was high. The slice dropped to 1 ms, equal to the guard, so batch tasks always ended before they could be interrupted and urgent tasks waited in line instead. Typical (P95) latency got worse. We now keep the slice at 5 ms and tune the guard, which had a clear effect in a single exploratory run on 4 virtual CPUs:

| Guard (slice 5 ms) | P99 wakeup delay | Context switches per second |
|---|---|---|
| 1000 µs | 1281 µs | 2311 |
| 500 µs | 642 µs | 2395 |
| 100 µs | 514 µs | 2465 |

**Missed preemptions.** Checking only at wakeup left a P99 of about 2.1 ms, because sometimes no batch task had reached its guard yet and nothing checked again. The tick check fixed this.

**A virtual machine that misreports its caches.** In VirtualBox the live table showed work being stolen between L3 groups, although the processor has only one L3 cache. The VirtualBox log confirmed that it tells the guest each virtual CPU has a private L3. The scheduler therefore built one queue per CPU, and an urgent task could only interrupt its own CPU. `sched_ctl` now treats "every CPU has its own L3" as a single group. We checked this logic against six made-up CPU layouts.

## 5. Evaluation

### 5.1 Method

- Load: stress-ng with twice as many CPU-bound jobs as CPUs.
- `latmon`: 8 threads that wake about every 10 ms and work for 0.2 ms. It is our own tool, does not depend on the scheduler, and measures how late each wakeup is.
- `schbench`: an established scheduler benchmark, as a cross-check.
- `hackbench`: 160 processes sending messages, measured without other load.
- Five trials per configuration, taken in turns so that slow changes on the host affect all configurations equally. We report the median and the range.
- `eevdf-nice` runs the batch jobs at `nice 19` under the default scheduler. It is the simple alternative any proposal of a new scheduler has to be compared with.

### 5.2 Results

Machine: kernel 7.0.0-43-generic, 4 CPUs, 13th Gen Intel(R) Core(TM) i7-1355U, QEMU/KVM virtual machine

Median of all trials, with (lowest to highest). Change is against the Linux default.

| Measurement | EEVDF (Linux default) | EEVDF, batch at nice 19 | V1 naive | V2 per-LLC | V3 adaptive |
|---|---|---|---|---|---|
| Wakeup delay P50 (latmon), µs, lower is better | **42** (38 to 87) | **36** (34 to 41) -14% | **1,978** (1,228 to 3,158) +4609% | **2,125** (1,990 to 2,375) +4959% | **78** (76 to 87) +85% |
| Wakeup delay P99 (latmon), µs, lower is better | **3,241** (3,133 to 3,815) | **1,334** (960 to 2,613) -59% | **19,936** (19,892 to 20,096) +515% | **5,680** (5,598 to 5,726) +75% | **793** (528 to 3,655) -76% |
| Wakeup delay P99.9 (latmon), µs, lower is better | **4,341** (4,205 to 7,316) | **2,982** (2,900 to 8,469) -31% | **20,518** (20,383 to 25,804) +373% | **5,978** (5,880 to 6,004) +38% | **1,791** (1,316 to 8,925) -59% |
| Response time P99 (latmon), µs, lower is better | **3,450** (3,345 to 4,182) | **1,687** (1,240 to 2,827) -51% | **20,141** (20,096 to 20,301) +484% | **5,881** (5,800 to 5,944) +70% | **1,155** (899 to 3,962) -67% |
| Wakeup delay P99 (schbench), µs, lower is better | **1,001** (999 to 1,013) | **1,019** (811 to 1,270) +2% | **216** (148 to 264) -78% | **206** (202 to 222) -79% | **97** (90 to 109) -90% |
| Batch throughput (stress-ng), ops/s, higher is better | **3,436** (3,251 to 3,856) | **3,505** (3,298 to 3,957) +2% | **3,386** (3,355 to 3,764) -1% | **3,446** (3,439 to 3,564) +0% | **3,376** (3,358 to 3,425) -2% |
| hackbench run time, s, lower is better | **0.56** (0.31 to 0.62) | **0.57** (0.52 to 0.63) +3% | **0.55** (0.52 to 0.63) -1% | **0.58** (0.56 to 0.64) +5% | **0.60** (0.54 to 0.83) +8% |

![Benchmark results](../results/bench.png)

### 5.3 Discussion

**V1 is much worse than Linux on the main test.** Its P99 is 20 ms, exactly the length of its time slice. Being first in the queue does not help while nobody makes room. The proposal expected lock contention to be the main weakness of this version. On 4 CPUs the missing preemption mattered far more, and we saw no evidence of contention: hackbench times are the same within the variation.

**V2 fixes fairness, not latency.** Deadline order lets batch tasks progress (tested on V3, which orders its queues the same way), and P99 follows the shorter 5 ms slice. It is still worse than EEVDF, which can preempt.

**V3 has the lowest P99 and P99.9 of all configurations.** The median P99 is 76% below the default scheduler and 41% below `nice`. Two points qualify this:

- *One trial was much worse.* Trial 3 had a P99 of 3.7 ms, similar to the default scheduler. We did not find the cause. Interference from the host is possible, and so is a weakness of our scheduler. The other four trials were between 0.5 and 0.9 ms.
- *The median delay rose* from 42 to 78 µs. Most wakeups are slightly slower, and in exchange the long delays are rarer.

**The two latency tools disagree about V1 and V2.** In schbench both beat the default scheduler. We did not investigate the reason. It shows that a single benchmark is not enough to judge a scheduler.

**Costs.** Throughput and hackbench times differ by less than the variation between trials, so we cannot claim a difference in either direction.

### 5.4 Safety and correctness tests

`tests/run_tests.sh` passes on kernel 7.0.0-43:

| Test | Checks |
|---|---|
| options | invalid settings are refused |
| modes | each version loads and unloads cleanly |
| kill | Linux returns to EEVDF after `kill -9` of the control program |
| swap | 12 live switches under full load |
| starvation | V1 starves a batch task and is removed by the watchdog; V3 keeps it running |
| topology | urgent tasks stay on the (simulated) P-cores; work is stolen between (simulated) L3 groups |
| stress | fork, yield, affinity, futex and context-switch storms plus hackbench |

## 6. Limitations

- **Virtual machine only.** All numbers come from a 4-CPU virtual machine on a laptop. The host also schedules the virtual CPUs, which adds noise. The comparison between configurations is meaningful; the absolute values are not those of real hardware.
- **No per-LLC speed claim.** The processor has a single L3 cache. Per-LLC queues and work stealing were tested for correctness on a simulated two-cache machine, but their speed benefit could not be measured. The same applies to P-core placement, because virtual CPUs hide the core type.
- **No hardware counters.** Cache misses and instructions per cycle are not available in the virtual machine, so the planned `perf stat` analysis was not done.
- **One kind of urgent load.** The Redis/HTTP test from the proposal was not carried out.
- **The classification can be wrong.** An interactive program that computes for more than 2 ms at a time, such as a game, is treated as batch.
- **Rare long delays under overload.** With 80 extra urgent threads on 4 CPUs, V3 kept the P99 wakeup delay near 0.9 ms, but in both 14-second runs one single second reached about 150 ms. We suspect an urgent thread that was briefly classified as batch; we have not confirmed this.
- **The idea is not new.** scx_lavd and scx_bpfland also favour interactive tasks. We did not measure against them.

## 7. Future work (Final Year Project)

Container tiers through cgroup v2, bare-metal measurement on a processor with several L3 caches, hardware counters as input to the feedback loop, and a comparison with scx_lavd and scx_bpfland.

## References

1. J. T. Humphries, N. Natu, A. Chaugule, O. Weisse, B. Rhoden, J. Don, L. Rizzo, O. Rombakh, P. Turner, C. Kozyrakis. "ghOSt: Fast & Flexible User-Space Delegation of Linux Scheduling." SOSP 2021, pp. 588-604. https://doi.org/10.1145/3477132.3483542
2. K. Kaffes, J. T. Humphries, D. Mazières, C. Kozyrakis. "Syrup: User-Defined Scheduling Across the Stack." SOSP 2021, pp. 605-620. https://doi.org/10.1145/3477132.3483548
3. Linux kernel documentation. "Extensible Scheduler Class." https://docs.kernel.org/scheduler/sched-ext.html
4. sched_ext project. "Sched_ext Schedulers and Tools." https://github.com/sched-ext/scx
5. J. Corbet. "An EEVDF CPU scheduler for Linux." LWN.net, March 2023. https://lwn.net/Articles/925371/
6. I. Stoica, H. Abdel-Wahab. "Earliest Eligible Virtual Deadline First: A Flexible and Accurate Mechanism for Proportional Share Resource Allocation." Technical report, 1995.
7. C. Mason. "schbench." https://github.com/masoncl/schbench

The scheduler started from the structure of `tools/sched_ext/scx_simple.bpf.c` in the Linux source (T. Heo, D. Vernet, Meta), and `include/scx/` is copied unchanged from Linux v7.0.
