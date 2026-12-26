/* SPDX-License-Identifier: GPL-2.0 */
/*
 * Things that the kernel part (sched_adaptive.bpf.c) and the normal program
 * (sched_ctl.c) must agree on.
 */
#ifndef __SCHED_ADAPTIVE_H
#define __SCHED_ADAPTIVE_H

#define MAX_CPUS	64	/* largest machine we support */
#define MAX_LLCS	16	/* largest number of L3 cache groups */

/* Which version of the scheduler to run. */
enum sched_mode {
	MODE_FIFO	= 0,	/* Phase 1A: one queue, first come first served  */
	MODE_NAIVE	= 1,	/* Version 1: two global queues, strict priority */
	MODE_LLC	= 2,	/* Version 2: per-LLC queues, virtual deadlines  */
	MODE_ADAPTIVE	= 3,	/* Version 3: V2 + P-cores, preemption, tuning   */
};

/* The two kinds of task. */
enum task_class {
	CLASS_BATCH		= 0,
	CLASS_INTERACTIVE	= 1,
	NR_CLASSES		= 2,
};

/* Event counters shown by sched_ctl. */
enum stat_id {
	STAT_DIRECT,		/* found an idle CPU, no waiting at all    */
	STAT_QUEUED,		/* every CPU was busy, had to join a queue */
	STAT_STOLEN,		/* taken from another L3 group's queue     */
	STAT_PREEMPT,		/* interrupted a batch task for an urgent one */
	STAT_KTHREAD,		/* kernel thread that used the fast path   */
	NR_COUNTERS,
};

/*
 * Waiting times go into a histogram: 8 buckets per power of two, in
 * microseconds, so any percentile is accurate to about 12%.
 */
#define HIST_BUCKETS	176

struct lat_hist {
	unsigned long long count[HIST_BUCKETS];
};

#endif
