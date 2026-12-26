/* SPDX-License-Identifier: GPL-2.0 */
/*
 * sched_adaptive - a workload-aware CPU scheduler built on sched_ext.
 *
 * This file runs INSIDE the Linux kernel. Linux calls the functions below
 * ("callbacks") whenever it needs a scheduling decision:
 *
 *   select_cpu()  a task woke up: which CPU should it use?
 *   enqueue()     no CPU was free: which queue does it wait in, and where?
 *   dispatch()    a CPU has nothing to do: which waiting task does it get?
 *   running()     a task starts running now
 *   stopping()    a task stops running now
 *
 * and tick(), about once per millisecond on every busy CPU.
 *
 * A waiting queue is called a DSQ (dispatch queue). Every CPU already has its
 * own built-in one, SCX_DSQ_LOCAL. We add our own shared ones.
 *
 * The overall structure (vtime ordering, idle CPU shortcut) follows the
 * kernel's example scheduler tools/sched_ext/scx_simple.bpf.c. The headers in
 * include/scx/ are copied unchanged from Linux v7.0.
 */
#include <scx/common.bpf.h>
#include "sched_adaptive.h"

char _license[] SEC("license") = "GPL";

UEI_DEFINE(uei);		/* carries the reason why the scheduler stopped */

#define NSEC_PER_USEC	1000ULL
#define NSEC_PER_MSEC	1000000ULL

/* Queue numbers. Queues 0 .. nr_llcs-1 are the per-LLC queues. */
#define DSQ_FIFO	100
#define DSQ_VIP		101
#define DSQ_BATCH	102

/* ---- Settings: sched_ctl fills these in before loading, then fixed ----- */

const volatile u32 mode = MODE_ADAPTIVE;
const volatile u32 nr_cpus = 1;
const volatile u32 nr_llcs = 1;
const volatile u32 cpu_llc[MAX_CPUS];	/* which L3 group a CPU belongs to   */
const volatile bool cpu_big[MAX_CPUS];	/* is it a fast Performance core?    */
const volatile bool has_big_little;	/* does this PC mix P- and E-cores?  */

/* A task is interactive if it runs in bursts shorter than this ... */
const volatile u64 interactive_burst_ns = 2 * NSEC_PER_MSEC;
/* ... and uses less than this share of a CPU overall (1024 = 100%). */
const volatile u64 interactive_util_max = 512;
/* How much earlier than "now" a task that slept may be placed. */
const volatile u64 sleep_credit_ns = 10 * NSEC_PER_MSEC;
/* Preemption guard 2: the new task must be more urgent by this margin. */
const volatile u64 preempt_margin_ns = 1 * NSEC_PER_MSEC;

/* How long a batch task may run before the next one gets a turn. */
const volatile u64 batch_slice_ns = 5 * NSEC_PER_MSEC;

/* ---- Live setting: sched_ctl changes this while we run (Version 3) ----- */

/*
 * Preemption guard 1: a batch task gets to run at least this long before an
 * urgent task may interrupt it. Small = low latency, large = few interruptions.
 */
u64 min_run_ns = 1 * NSEC_PER_MSEC;

/* ---- Per-task and per-CPU memory --------------------------------------- */

struct task_ctx {
	u64 vruntime;		/* CPU time used, adjusted for priority      */
	u64 deadline;		/* position in the queue: smaller runs first */
	u64 avg_burst;		/* moving average: CPU used between sleeps   */
	u64 burst;		/* CPU used since the last sleep             */
	u64 util;		/* share of a CPU used recently, of 1024     */
	u64 win_start;		/* start of the current measuring window     */
	u64 win_run;		/* CPU used inside that window               */
	u64 wait_start;		/* when it began waiting for a CPU           */
	u64 run_start;		/* when it began running                     */
};

struct {
	__uint(type, BPF_MAP_TYPE_TASK_STORAGE);
	__uint(map_flags, BPF_F_NO_PREALLOC);
	__type(key, int);
	__type(value, struct task_ctx);
} task_ctxs SEC(".maps");

struct cpu_ctx {
	u64 deadline;		/* deadline of the task running here */
	u64 run_start;		/* when that task started            */
	u64 last_kick;		/* when we last interrupted this CPU */
	u32 runs_batch;		/* 1 while a batch task runs here    */
} __attribute__((aligned(64)));	/* own cache line: no false sharing  */

struct {
	__uint(type, BPF_MAP_TYPE_ARRAY);
	__uint(max_entries, MAX_CPUS);
	__type(key, u32);
	__type(value, struct cpu_ctx);
} cpu_ctxs SEC(".maps");

struct {
	__uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);
	__uint(max_entries, NR_COUNTERS);
	__type(key, u32);
	__type(value, u64);
} stats SEC(".maps");

struct {
	__uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);
	__uint(max_entries, NR_CLASSES);
	__type(key, u32);
	__type(value, struct lat_hist);
} wait_hist SEC(".maps");

/* The set of Performance cores, used only on P-core/E-core machines. */
#define private(name) SEC(".data." #name) __hidden __attribute__((aligned(8)))
private(A) struct bpf_cpumask __kptr *big_mask;

/*
 * The shared virtual clock. It follows the vruntime of the tasks that get to
 * run and only moves forward.
 */
static u64 vtime_now;

/* ---- Small helpers ------------------------------------------------------ */

static __always_inline void stat_inc(u32 id)
{
	u64 *cnt = bpf_map_lookup_elem(&stats, &id);

	if (cnt)
		(*cnt)++;
}

static __always_inline struct task_ctx *get_tctx(struct task_struct *p)
{
	return bpf_task_storage_get(&task_ctxs, p, 0, 0);
}

/* NULL if there is no such CPU, so -1 is safe to pass. */
static __always_inline struct cpu_ctx *get_cctx(s32 cpu)
{
	u32 key = cpu;

	return bpf_map_lookup_elem(&cpu_ctxs, &key);
}

static __always_inline u32 llc_of(s32 cpu)
{
	/* MEMBER_VPTR = array access the verifier can prove to be in bounds */
	const volatile u32 *llc = MEMBER_VPTR(cpu_llc, [cpu]);

	return llc ? *llc : 0;
}

/*
 * Turn real time into virtual time. weight is 100 for a normal task, more for
 * a high-priority one (nice < 0). More weight = the clock runs slower for that
 * task, so it receives more CPU.
 */
static __always_inline u64 scale_by_weight(const struct task_struct *p, u64 ns)
{
	u64 weight = p->scx.weight;

	return ns * 100 / (weight ? weight : 1);
}

/* new average = 3/4 old + 1/4 new. No floating point allowed in the kernel. */
static __always_inline u64 ewma(u64 old, u64 new)
{
	return (old * 3 + new) >> 2;
}

/*
 * Interactive = short bursts AND low total CPU use. The second test catches
 * heavy jobs that merely pause often for disk or network.
 */
static __always_inline bool is_interactive(const struct task_ctx *tctx)
{
	u64 burst = tctx->burst > tctx->avg_burst ? tctx->burst : tctx->avg_burst;

	return burst < interactive_burst_ns && tctx->util < interactive_util_max;
}

/* A kernel thread that may only run on one CPU, e.g. most kworkers. */
static __always_inline bool is_percpu_kthread(const struct task_struct *p)
{
	return (p->flags & PF_KTHREAD) && p->nr_cpus_allowed == 1;
}

static __always_inline u64 slice_for(const struct task_ctx *tctx)
{
	if (mode <= MODE_NAIVE)
		return SCX_SLICE_DFL;		/* the kernel's default, 20 ms */
	if (is_interactive(tctx))
		return interactive_burst_ns;
	return batch_slice_ns;
}

static __always_inline void record_wait(u32 class, u64 wait_ns)
{
	struct lat_hist *hist = bpf_map_lookup_elem(&wait_hist, &class);
	u64 us = wait_ns / NSEC_PER_USEC;
	u32 msb = 0, idx, v;

	if (!hist)
		return;
	if (us > 0xffffff)
		us = 0xffffff;

	if (us < 8) {
		idx = us;
	} else {
		/* msb = position of the highest set bit */
		v = us;
		if (v >> 16) { msb += 16; v >>= 16; }
		if (v >> 8)  { msb += 8;  v >>= 8; }
		if (v >> 4)  { msb += 4;  v >>= 4; }
		if (v >> 2)  { msb += 2;  v >>= 2; }
		if (v >> 1)  { msb += 1; }
		idx = (msb - 2) * 8 + ((us >> (msb - 3)) & 7);
	}
	if (idx < HIST_BUCKETS)
		hist->count[idx]++;
}

/* ---- Callback 1: a task woke up, pick a CPU ----------------------------- */

static s32 pick_cpu(struct task_struct *p, struct task_ctx *tctx, s32 prev_cpu,
		    u64 wake_flags, bool *is_idle)
{
	struct bpf_cpumask *big;
	s32 cpu;

	if (mode <= MODE_NAIVE) {
		/* Topology-blind: the old CPU if idle, else any idle CPU. */
		if (bpf_cpumask_test_cpu(prev_cpu, p->cpus_ptr) &&
		    scx_bpf_test_and_clear_cpu_idle(prev_cpu)) {
			*is_idle = true;
			return prev_cpu;
		}
		cpu = scx_bpf_pick_idle_cpu(p->cpus_ptr, 0);
		*is_idle = cpu >= 0;
		return cpu >= 0 ? cpu : prev_cpu;
	}

	/* Version 3, P-core/E-core machines: urgent tasks try P-cores first. */
	if (mode == MODE_ADAPTIVE && has_big_little && is_interactive(tctx) &&
	    (bpf_core_type_exists(struct scx_bpf_select_cpu_and_args) ||
	     bpf_ksym_exists(scx_bpf_select_cpu_and___compat))) {
		big = big_mask;
		if (big) {
			cpu = scx_bpf_select_cpu_and(p, prev_cpu, wake_flags,
						     cast_mask(big), 0);
			if (cpu >= 0) {
				*is_idle = true;
				return cpu;
			}
		}
	}

	/*
	 * The kernel's helper already knows about Hyper-Threading and L3: it
	 * prefers a fully idle core, then the old CPU, then the same L3 group.
	 */
	return scx_bpf_select_cpu_dfl(p, prev_cpu, wake_flags, is_idle);
}

s32 BPF_STRUCT_OPS(adaptive_select_cpu, struct task_struct *p, s32 prev_cpu,
		   u64 wake_flags)
{
	struct task_ctx *tctx = get_tctx(p);
	bool is_idle = false;
	s32 cpu;

	if (!tctx)
		return prev_cpu;

	cpu = pick_cpu(p, tctx, prev_cpu, wake_flags, &is_idle);
	if (is_idle) {
		/* A free CPU: skip the queues and start immediately. */
		stat_inc(STAT_DIRECT);
		scx_bpf_dsq_insert(p, SCX_DSQ_LOCAL, slice_for(tctx), 0);
	}
	return cpu;
}

/* ---- Callback 2: no CPU was free, join a queue -------------------------- */

/*
 * Decide the task's place in line. Like EEVDF: deadline = CPU time already
 * used + the time it is asking for. Interactive tasks ask for very little and
 * therefore land near the front.
 *
 * Batch tasks cannot starve: a waiting task's deadline stays fixed while the
 * clock of everybody who runs keeps moving past it.
 */
static void set_deadline(struct task_struct *p, struct task_ctx *tctx,
			 u64 enq_flags)
{
	bool interactive = is_interactive(tctx);
	u64 request, earliest;

	/* A long sleep must not be saved up as unlimited credit. */
	if (enq_flags & SCX_ENQ_WAKEUP) {
		earliest = vtime_now - (interactive ? sleep_credit_ns : 0);
		if (time_before(tctx->vruntime, earliest))
			tctx->vruntime = earliest;
	}

	request = interactive ? tctx->avg_burst : batch_slice_ns;
	tctx->deadline = tctx->vruntime + scale_by_weight(p, request);
}

/*
 * An urgent task is waiting and all CPUs are busy. Find the CPU running the
 * least urgent batch task and interrupt it. Both guards exist to prevent an
 * "IPI storm", where CPUs do nothing but interrupt each other.
 */
static void try_preempt(struct task_struct *p, struct task_ctx *tctx, u32 llc,
			u64 now)
{
	u64 latest = tctx->deadline + preempt_margin_ns;	/* guard 2 */
	struct cpu_ctx *cctx;
	s32 victim = -1;
	int i;

	bpf_for(i, 0, nr_cpus) {
		cctx = get_cctx(i);
		if (!cctx || !cctx->runs_batch || llc_of(i) != llc)
			continue;
		if (time_delta(now, cctx->run_start) < (s64)min_run_ns ||
		    time_delta(now, cctx->last_kick) < (s64)min_run_ns)
			continue;				/* guard 1 */
		if (!time_before(latest, cctx->deadline))
			continue;
		if (!bpf_cpumask_test_cpu(i, p->cpus_ptr))
			continue;
		latest = cctx->deadline;
		victim = i;
	}

	cctx = get_cctx(victim);
	if (!cctx)
		return;
	cctx->last_kick = now;
	stat_inc(STAT_PREEMPT);
	scx_bpf_kick_cpu(victim, SCX_KICK_PREEMPT);
}

void BPF_STRUCT_OPS(adaptive_enqueue, struct task_struct *p, u64 enq_flags)
{
	struct task_ctx *tctx = get_tctx(p);
	u64 now = scx_bpf_now();
	s32 idle_cpu;
	u32 llc;

	/*
	 * Challenge 6: kernel threads that belong to one CPU (kworker etc.) go
	 * straight to that CPU, so our policy can never block the system.
	 */
	if (!tctx || is_percpu_kthread(p)) {
		stat_inc(STAT_KTHREAD);
		scx_bpf_dsq_insert(p, SCX_DSQ_LOCAL, SCX_SLICE_DFL, enq_flags);
		return;
	}

	if (!tctx->wait_start)
		tctx->wait_start = now;
	stat_inc(STAT_QUEUED);

	if (mode == MODE_FIFO) {
		scx_bpf_dsq_insert(p, DSQ_FIFO, slice_for(tctx), enq_flags);
		return;
	}
	if (mode == MODE_NAIVE) {
		scx_bpf_dsq_insert(p, is_interactive(tctx) ? DSQ_VIP : DSQ_BATCH,
				   slice_for(tctx), enq_flags);
		return;
	}

	llc = llc_of(scx_bpf_task_cpu(p));
	set_deadline(p, tctx, enq_flags);
	scx_bpf_dsq_insert_vtime(p, llc, slice_for(tctx), tctx->deadline,
				 enq_flags);

	/* If a CPU went idle in the meantime, wake it to take the task. */
	idle_cpu = scx_bpf_pick_idle_cpu(p->cpus_ptr, 0);
	if (idle_cpu >= 0) {
		scx_bpf_kick_cpu(idle_cpu, SCX_KICK_IDLE);
		return;
	}

	if (mode == MODE_ADAPTIVE && (enq_flags & SCX_ENQ_WAKEUP) &&
	    is_interactive(tctx))
		try_preempt(p, tctx, llc, now);
}

/*
 * Called about every millisecond on each busy CPU. try_preempt() finds nobody
 * when all batch tasks have only just started, so check again here: once the
 * running batch task had its minimum time and an urgent task is still first in
 * line, end the batch task's slice.
 */
void BPF_STRUCT_OPS(adaptive_tick, struct task_struct *p)
{
	s32 cpu = scx_bpf_task_cpu(p);
	struct cpu_ctx *cctx = get_cctx(cpu);
	struct task_struct *first;
	struct task_ctx *first_tctx;

	if (mode != MODE_ADAPTIVE || !cctx || !cctx->runs_batch ||
	    time_delta(scx_bpf_now(), cctx->run_start) < (s64)min_run_ns)
		return;

	bpf_rcu_read_lock();
	first = __COMPAT_scx_bpf_dsq_peek(llc_of(cpu));
	if (first && bpf_cpumask_test_cpu(cpu, first->cpus_ptr)) {
		first_tctx = get_tctx(first);
		if (first_tctx && is_interactive(first_tctx) &&
		    time_before(first_tctx->deadline + preempt_margin_ns,
				cctx->deadline)) {
			scx_bpf_task_set_slice(p, 0);
			stat_inc(STAT_PREEMPT);
		}
	}
	bpf_rcu_read_unlock();
}

/* ---- Callback 3: a CPU wants work --------------------------------------- */

void BPF_STRUCT_OPS(adaptive_dispatch, s32 cpu, struct task_struct *prev)
{
	u32 llc = llc_of(cpu);
	int i;

	if (mode == MODE_FIFO) {
		scx_bpf_dsq_move_to_local(DSQ_FIFO);
		return;
	}
	if (mode == MODE_NAIVE) {
		/* Strict priority. This is what lets batch tasks starve. */
		if (!scx_bpf_dsq_move_to_local(DSQ_VIP))
			scx_bpf_dsq_move_to_local(DSQ_BATCH);
		return;
	}

	/* Our own L3 group first: its data is still in our cache. */
	if (scx_bpf_dsq_move_to_local(llc))
		return;

	/* Nothing here: help a neighbouring group ("work stealing"). */
	bpf_for(i, 1, nr_llcs) {
		if (scx_bpf_dsq_move_to_local((llc + i) % nr_llcs)) {
			stat_inc(STAT_STOLEN);
			return;
		}
	}
}

/* ---- Callbacks 4 and 5: measure what every task does -------------------- */

void BPF_STRUCT_OPS(adaptive_runnable, struct task_struct *p, u64 enq_flags)
{
	struct task_ctx *tctx = get_tctx(p);

	if (tctx)
		tctx->wait_start = scx_bpf_now();
}

void BPF_STRUCT_OPS(adaptive_running, struct task_struct *p)
{
	struct cpu_ctx *cctx = get_cctx(scx_bpf_task_cpu(p));
	struct task_ctx *tctx = get_tctx(p);
	u64 now = scx_bpf_now();
	bool interactive;

	if (!tctx)
		return;

	interactive = is_interactive(tctx);
	if (tctx->wait_start) {
		s64 wait = time_delta(now, tctx->wait_start);

		/* The numbers are about programs, not the kernel's own threads */
		if (!(p->flags & PF_KTHREAD))
			record_wait(interactive ? CLASS_INTERACTIVE : CLASS_BATCH,
				    wait > 0 ? wait : 0);
		tctx->wait_start = 0;
	}
	tctx->run_start = now;

	/*
	 * Several CPUs may do this at once and one update may get lost. That
	 * only makes the clock lag for a moment, so no lock is needed.
	 */
	if (time_before(vtime_now, tctx->vruntime))
		vtime_now = tctx->vruntime;

	if (cctx) {
		/* A task that found an idle CPU has no fresh deadline yet. */
		cctx->deadline = tctx->vruntime +
			scale_by_weight(p, interactive ? tctx->avg_burst :
							 batch_slice_ns);
		cctx->run_start = now;
		cctx->runs_batch = !interactive && !is_percpu_kthread(p);
	}
}

void BPF_STRUCT_OPS(adaptive_stopping, struct task_struct *p, bool runnable)
{
	struct cpu_ctx *cctx = get_cctx(scx_bpf_task_cpu(p));
	struct task_ctx *tctx = get_tctx(p);
	u64 now = scx_bpf_now();
	s64 ran, window;

	if (cctx)
		cctx->runs_batch = 0;
	if (!tctx)
		return;

	ran = time_delta(now, tctx->run_start);
	if (ran < 0)
		ran = 0;

	tctx->vruntime += scale_by_weight(p, ran);
	tctx->burst += ran;
	tctx->win_run += ran;

	/* Every 100 ms: what share of a CPU did this task use? */
	window = time_delta(now, tctx->win_start);
	if (window >= (s64)(100 * NSEC_PER_MSEC)) {
		tctx->util = ewma(tctx->util,
				  tctx->win_run * 1024 / (u64)window);
		tctx->win_start = now;
		tctx->win_run = 0;
	}

	/* Going to sleep: the burst is complete, add it to the average. */
	if (!runnable) {
		tctx->avg_burst = ewma(tctx->avg_burst, tctx->burst);
		tctx->burst = 0;
	}
}

/* ---- Start and stop ----------------------------------------------------- */

/* Called once for every task on the system. */
s32 BPF_STRUCT_OPS_SLEEPABLE(adaptive_init_task, struct task_struct *p,
			     struct scx_init_task_args *args)
{
	struct task_ctx *tctx;

	tctx = bpf_task_storage_get(&task_ctxs, p, 0,
				    BPF_LOCAL_STORAGE_GET_F_CREATE);
	if (!tctx)
		return -ENOMEM;

	/* New tasks count as batch until their first short burst. */
	tctx->avg_burst = interactive_burst_ns;
	tctx->win_start = scx_bpf_now();
	return 0;
}

/* The task joins our scheduler: it starts at the current virtual time. */
void BPF_STRUCT_OPS(adaptive_enable, struct task_struct *p)
{
	struct task_ctx *tctx = get_tctx(p);

	if (tctx)
		tctx->vruntime = vtime_now;
}

static s32 init_big_mask(void)
{
	struct bpf_cpumask *mask;
	int i;

	mask = bpf_cpumask_create();
	if (!mask)
		return -ENOMEM;
	bpf_for(i, 0, nr_cpus) {
		if (i < MAX_CPUS && cpu_big[i])
			bpf_cpumask_set_cpu(i, mask);
	}
	mask = bpf_kptr_xchg(&big_mask, mask);
	if (mask)
		bpf_cpumask_release(mask);
	return 0;
}

s32 BPF_STRUCT_OPS_SLEEPABLE(adaptive_init)
{
	s32 ret;
	int i;

	if (mode == MODE_FIFO)
		return scx_bpf_create_dsq(DSQ_FIFO, -1);

	if (mode == MODE_NAIVE) {
		ret = scx_bpf_create_dsq(DSQ_VIP, -1);
		return ret ? ret : scx_bpf_create_dsq(DSQ_BATCH, -1);
	}

	bpf_for(i, 0, nr_llcs) {
		ret = scx_bpf_create_dsq(i, -1);
		if (ret)
			return ret;
	}
	return has_big_little ? init_big_mask() : 0;
}

void BPF_STRUCT_OPS(adaptive_exit, struct scx_exit_info *ei)
{
	UEI_RECORD(uei, ei);
}

SCX_OPS_DEFINE(adaptive_ops,
	       .select_cpu	= (void *)adaptive_select_cpu,
	       .enqueue		= (void *)adaptive_enqueue,
	       .dispatch	= (void *)adaptive_dispatch,
	       .tick		= (void *)adaptive_tick,
	       .runnable	= (void *)adaptive_runnable,
	       .running		= (void *)adaptive_running,
	       .stopping	= (void *)adaptive_stopping,
	       .init_task	= (void *)adaptive_init_task,
	       .enable		= (void *)adaptive_enable,
	       .init		= (void *)adaptive_init,
	       .exit		= (void *)adaptive_exit,
	       .timeout_ms	= 5000,
	       .name		= "adaptive");
