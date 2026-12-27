/* SPDX-License-Identifier: GPL-2.0 */
/*
 * sched_ctl - the normal program that controls the scheduler.
 *
 *   1. reads the CPU layout from /sys,
 *   2. loads sched_adaptive.bpf.c into the kernel and switches it on,
 *   3. prints live numbers every second,
 *   4. in adaptive mode, tunes the preemption guard from those numbers,
 *   5. on Ctrl+C switches back to Linux's own scheduler (EEVDF).
 */
#include <errno.h>
#include <getopt.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <bpf/bpf.h>
#include <scx/common.h>
#include "sched_adaptive.h"
#include "sched_adaptive.bpf.skel.h"

#define SLICE_MIN_US	1000
#define SLICE_MAX_US	20000
#define GUARD_MIN_US	100
#define GUARD_MAX_US	4000

/* Tells latmon which of our modes is active; removed when we stop. */
#define MODE_FILE	"/run/sched_ctl.mode"

static const char *const mode_names[] = { "fifo", "naive", "llc", "adaptive" };

struct topology {
	unsigned int nr_cpus, nr_llcs;
	unsigned int llc[MAX_CPUS];
	bool big[MAX_CPUS];
	bool hybrid;
	bool llc_ignored;	/* the reported L3 layout made no sense */
	char siblings[MAX_CPUS][32];
};

struct snapshot {
	unsigned long long stats[NR_COUNTERS];
	struct lat_hist hist[NR_CLASSES];
};

static bool verbose;
static volatile sig_atomic_t stop_requested;

static void on_signal(int sig)
{
	(void)sig;
	stop_requested = 1;
}

static void write_mode_file(const char *mode)
{
	FILE *f = fopen(MODE_FILE, "w");

	if (!f)
		return;		/* only a label for the monitor, not important */
	fprintf(f, "%s\n", mode);
	fclose(f);
}

static double now_ms(void)
{
	struct timespec ts;

	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec * 1e3 + ts.tv_nsec / 1e6;
}

static int print_libbpf(enum libbpf_print_level level, const char *fmt, va_list args)
{
	if (level == LIBBPF_DEBUG && !verbose)
		return 0;
	return vfprintf(stderr, fmt, args);
}

/* ---- CPU layout ---------------------------------------------------------- */

static bool read_line(const char *path, char *buf, size_t len)
{
	FILE *f = fopen(path, "r");
	bool ok;

	if (!f)
		return false;
	ok = fgets(buf, len, f) != NULL;
	fclose(f);
	if (ok)
		buf[strcspn(buf, "\n")] = '\0';
	return ok;
}

/* Parse a Linux CPU list such as "0-3,8". Returns false if it is malformed. */
static bool parse_cpu_list(const char *list, bool *set, unsigned int nr_cpus)
{
	const char *s = list;
	char *end;

	while (*s) {
		unsigned long first, last;

		first = last = strtoul(s, &end, 10);
		if (end == s)
			return false;
		if (*end == '-') {
			s = end + 1;
			last = strtoul(s, &end, 10);
			if (end == s)
				return false;
		}
		if (first > last || last >= nr_cpus)
			return false;
		for (; first <= last; first++)
			set[first] = true;
		if (*end == ',')
			end++;
		else if (*end)
			return false;
		s = end;
	}
	return true;
}

/* The CPUs sharing the highest-numbered cache level form one L3 group. */
static bool read_llc_list(unsigned int cpu, char *buf, size_t len)
{
	char path[128], level[16];
	int index, best_level = 0;

	for (index = 0; index < 8; index++) {
		snprintf(path, sizeof(path),
			 "/sys/devices/system/cpu/cpu%u/cache/index%d/level", cpu, index);
		if (!read_line(path, level, sizeof(level)))
			break;
		if (atoi(level) <= best_level)
			continue;
		snprintf(path, sizeof(path),
			 "/sys/devices/system/cpu/cpu%u/cache/index%d/shared_cpu_list",
			 cpu, index);
		if (read_line(path, buf, len))
			best_level = atoi(level);
	}
	return best_level > 0;
}

static void read_topology(struct topology *t, const char *forced_big)
{
	char lists[MAX_LLCS][256], buf[256], path[128];
	unsigned int cpu, i;
	long n = sysconf(_SC_NPROCESSORS_CONF);

	memset(t, 0, sizeof(*t));
	if (n < 1 || n > MAX_CPUS) {
		fprintf(stderr, "This program supports 1 to %d CPUs, found %ld\n", MAX_CPUS, n);
		exit(1);
	}
	t->nr_cpus = n;

	for (cpu = 0; cpu < t->nr_cpus; cpu++) {
		snprintf(path, sizeof(path),
			 "/sys/devices/system/cpu/cpu%u/topology/thread_siblings_list", cpu);
		if (!read_line(path, t->siblings[cpu], sizeof(t->siblings[cpu])))
			strcpy(t->siblings[cpu], "?");

		if (!read_llc_list(cpu, buf, sizeof(buf)))
			strcpy(buf, "unknown");		/* all such CPUs: one group */
		for (i = 0; i < t->nr_llcs && strcmp(lists[i], buf); i++)
			;
		if (i == t->nr_llcs) {
			if (i == MAX_LLCS) {
				fprintf(stderr, "More than %d L3 groups\n", MAX_LLCS);
				exit(1);
			}
			strcpy(lists[t->nr_llcs++], buf);
		}
		t->llc[cpu] = i;
	}

	/*
	 * VirtualBox tells its guest that every CPU has an L3 cache of its own,
	 * although the real CPUs share one. Believing it would give each CPU a
	 * separate queue, and an urgent task could only interrupt its own CPU.
	 * A group of one CPU is useless anyway, so use one group for all.
	 */
	if (t->nr_cpus > 1 && t->nr_llcs == t->nr_cpus) {
		memset(t->llc, 0, sizeof(t->llc));
		t->nr_llcs = 1;
		t->llc_ignored = true;
	}

	/* Intel hybrid CPUs list their P-cores here. */
	if (forced_big) {
		if (!parse_cpu_list(forced_big, t->big, t->nr_cpus)) {
			fprintf(stderr, "Bad CPU list '%s' (example: 0-3,8)\n", forced_big);
			exit(1);
		}
		t->hybrid = true;
	} else if (!access("/sys/devices/cpu_atom/cpus", R_OK) &&
		   read_line("/sys/devices/cpu_core/cpus", buf, sizeof(buf))) {
		t->hybrid = parse_cpu_list(buf, t->big, t->nr_cpus);
	}
}

static void print_topology(const struct topology *t)
{
	unsigned int cpu;

	printf("CPUs: %u   L3 groups: %u   P-core/E-core mix: %s\n",
	       t->nr_cpus, t->nr_llcs, t->hybrid ? "yes" : "no");
	if (t->llc_ignored)
		printf("(Every CPU reports its own L3 cache, typical for VirtualBox. Treated as one group.)\n");
	for (cpu = 0; cpu < t->nr_cpus; cpu++)
		printf("  cpu%-3u L3 group %u   shares a core with: %-8s %s\n", cpu,
		       t->llc[cpu], t->siblings[cpu],
		       t->hybrid ? (t->big[cpu] ? "P-core" : "E-core") : "");
}

/* ---- Numbers from the kernel --------------------------------------------- */

static void read_snapshot(struct sched_adaptive *skel, struct snapshot *out)
{
	int cpu, b, nr = libbpf_num_possible_cpus();
	struct lat_hist hist[nr];
	__u64 counts[nr];
	__u32 key;

	memset(out, 0, sizeof(*out));
	for (key = 0; key < NR_COUNTERS; key++) {
		if (bpf_map_lookup_elem(bpf_map__fd(skel->maps.stats), &key, counts))
			continue;
		for (cpu = 0; cpu < nr; cpu++)
			out->stats[key] += counts[cpu];
	}
	for (key = 0; key < NR_CLASSES; key++) {
		if (bpf_map_lookup_elem(bpf_map__fd(skel->maps.wait_hist), &key, hist))
			continue;
		for (cpu = 0; cpu < nr; cpu++)
			for (b = 0; b < HIST_BUCKETS; b++)
				out->hist[key].count[b] += hist[cpu].count[b];
	}
}

/* Undo record_wait() of the kernel side: bucket number -> microseconds. */
static double bucket_us(int idx)
{
	int msb;

	if (idx < 8)
		return idx;
	msb = idx / 8 + 2;
	return (double)((8ULL + idx % 8) << (msb - 3));
}

/* Percentile of everything that happened between two snapshots; -1 if none. */
static double percentile(const struct lat_hist *now, const struct lat_hist *old, double pct)
{
	unsigned long long total = 0, seen = 0;
	int b;

	for (b = 0; b < HIST_BUCKETS; b++)
		total += now->count[b] - old->count[b];
	if (!total)
		return -1;
	for (b = 0; b < HIST_BUCKETS; b++) {
		seen += now->count[b] - old->count[b];
		if (seen >= total * pct / 100.0)
			break;
	}
	return bucket_us(b);
}

/*
 * The feedback loop that makes the scheduler adaptive. The guard is how long a
 * batch task may run before an urgent task can interrupt it. Interactive tasks
 * wait too long -> interrupt sooner. Latency comfortably low -> interrupt
 * later, which leaves batch jobs undisturbed.
 */
static unsigned long long tune_guard(unsigned long long guard_us, double p99, double target_us)
{
	if (p99 < 0)
		return guard_us;
	if (p99 > target_us)
		guard_us = guard_us * 3 / 4;
	else if (p99 < target_us / 2)
		guard_us = guard_us * 5 / 4;
	if (guard_us < GUARD_MIN_US)
		guard_us = GUARD_MIN_US;
	if (guard_us > GUARD_MAX_US)
		guard_us = GUARD_MAX_US;
	return guard_us;
}

/* ---- Main ---------------------------------------------------------------- */

static void usage(const char *prog)
{
	printf("Usage: sudo %s [options]\n\n"
	       "  -m MODE   fifo, naive, llc or adaptive (default: adaptive)\n"
	       "  -s USEC   batch time slice for llc/adaptive (default: 5000)\n"
	       "  -l USEC   adaptive: wanted P99 wait of interactive tasks (default: 500)\n"
	       "  -g USEC   adaptive: fix the preemption guard, no automatic tuning\n"
	       "  -w MSEC   watchdog: give up if a task waits this long (default: 5000)\n"
	       "  -p CPUS   treat these CPUs as P-cores, e.g. 0-3 (default: detect)\n"
	       "  -q        do not print live numbers\n"
	       "  -t        only show the CPU layout, then exit (no sudo needed)\n"
	       "  -v        show libbpf debug output\n"
	       "  -h        this help\n\n"
	       "Press Ctrl+C to go back to the normal Linux scheduler.\n", prog);
}

static unsigned long parse_number(const char *arg, const char *name, unsigned long min,
				  unsigned long max)
{
	char *end;
	unsigned long v = strtoul(arg, &end, 10);

	if (*arg == '\0' || *end || v < min || v > max) {
		fprintf(stderr, "%s must be a number from %lu to %lu\n", name, min, max);
		exit(1);
	}
	return v;
}

int main(int argc, char **argv)
{
	unsigned long slice_us = 5000, target_us = 500, watchdog_ms = 5000;
	unsigned long guard_us = 1000;
	bool quiet = false, only_topology = false, tuning = true;
	const char *forced_big = NULL;
	struct sched_adaptive *skel;
	struct snapshot now, old;
	struct bpf_link *link;
	struct topology topo;
	int opt, mode = MODE_ADAPTIVE;
	unsigned int i, tick;
	double begin;

	while ((opt = getopt(argc, argv, "m:s:l:g:w:p:qtvh")) != -1) {
		switch (opt) {
		case 'm':
			for (mode = 0; mode <= MODE_ADAPTIVE; mode++)
				if (!strcmp(optarg, mode_names[mode]))
					break;
			if (mode > MODE_ADAPTIVE) {
				fprintf(stderr, "Unknown mode '%s'\n", optarg);
				return 1;
			}
			break;
		case 's':
			slice_us = parse_number(optarg, "-s", SLICE_MIN_US, SLICE_MAX_US);
			break;
		case 'l':
			target_us = parse_number(optarg, "-l", 10, 1000000);
			break;
		case 'g':
			guard_us = parse_number(optarg, "-g", GUARD_MIN_US, GUARD_MAX_US);
			tuning = false;
			break;
		case 'w':
			watchdog_ms = parse_number(optarg, "-w", 1000, 30000);
			break;
		case 'p': forced_big = optarg; break;
		case 'q': quiet = true; break;
		case 't': only_topology = true; break;
		case 'v': verbose = true; break;
		case 'h': usage(argv[0]); return 0;
		default:  usage(argv[0]); return 1;
		}
	}

	read_topology(&topo, forced_big);
	if (only_topology) {
		print_topology(&topo);
		return 0;
	}
	if (geteuid() != 0) {
		fprintf(stderr, "Changing the scheduler needs root. Run: sudo %s\n", argv[0]);
		return 1;
	}
	if (access("/sys/kernel/sched_ext", F_OK)) {
		fprintf(stderr, "This kernel has no sched_ext support. Linux 6.12 or newer is needed.\n");
		return 1;
	}

	libbpf_set_print(print_libbpf);
	signal(SIGINT, on_signal);
	signal(SIGTERM, on_signal);

	skel = SCX_OPS_OPEN(adaptive_ops, sched_adaptive);
	skel->rodata->mode = mode;
	skel->rodata->nr_cpus = topo.nr_cpus;
	skel->rodata->nr_llcs = topo.nr_llcs;
	skel->rodata->has_big_little = topo.hybrid;
	for (i = 0; i < topo.nr_cpus; i++) {
		skel->rodata->cpu_llc[i] = topo.llc[i];
		skel->rodata->cpu_big[i] = topo.big[i];
	}
	skel->rodata->batch_slice_ns = slice_us * 1000;
	skel->data->min_run_ns = guard_us * 1000;
	skel->struct_ops.adaptive_ops->timeout_ms = watchdog_ms;

	/* These two print the reason and exit if anything goes wrong. */
	begin = now_ms();
	SCX_OPS_LOAD(skel, adaptive_ops, sched_adaptive, uei);
	printf("Loaded: the kernel's verifier accepted the code (%.0f ms).\n", now_ms() - begin);
	fflush(stdout);
	begin = now_ms();
	link = SCX_OPS_ATTACH(skel, adaptive_ops, sched_adaptive);
	printf("Attached: all normal tasks moved to our scheduler (%.0f ms).\n\n", now_ms() - begin);

	write_mode_file(mode_names[mode]);
	print_topology(&topo);
	printf("\nScheduler ON, mode: %s. Ctrl+C = back to normal Linux.\n", mode_names[mode]);
	fflush(stdout);

	read_snapshot(skel, &old);
	for (tick = 0; !stop_requested && !UEI_EXITED(skel, uei); tick++) {
		const struct lat_hist *ih, *bh;
		double p99;

		sleep(1);
		read_snapshot(skel, &now);
		ih = &now.hist[CLASS_INTERACTIVE];
		bh = &now.hist[CLASS_BATCH];
		p99 = percentile(ih, &old.hist[CLASS_INTERACTIVE], 99);

		if (!quiet) {
			if (tick % 20 == 0)
				printf("\n%28s | %16s | %7s | %s\n%28s | %16s | %7s |\n",
				       "interactive wait (us)", "batch wait (us)", "guard",
				       "direct  queued  stolen preempt kthread   (per second)",
				       "P50      P99", "P50      P99", "(us)");
			printf("%19.0f %8.0f | %7.0f %8.0f | %7llu | %6llu %7llu %7llu %7llu %7llu\n",
			       percentile(ih, &old.hist[CLASS_INTERACTIVE], 50), p99,
			       percentile(bh, &old.hist[CLASS_BATCH], 50),
			       percentile(bh, &old.hist[CLASS_BATCH], 99),
			       (unsigned long long)skel->data->min_run_ns / 1000,
			       now.stats[STAT_DIRECT] - old.stats[STAT_DIRECT],
			       now.stats[STAT_QUEUED] - old.stats[STAT_QUEUED],
			       now.stats[STAT_STOLEN] - old.stats[STAT_STOLEN],
			       now.stats[STAT_PREEMPT] - old.stats[STAT_PREEMPT],
			       now.stats[STAT_KTHREAD] - old.stats[STAT_KTHREAD]);
			fflush(stdout);
		}
		if (mode == MODE_ADAPTIVE && tuning)
			skel->data->min_run_ns =
				tune_guard(skel->data->min_run_ns / 1000, p99, target_us) * 1000;
		old = now;
	}

	i = UEI_EXITED(skel, uei);	/* did the kernel stop us, not the user? */
	bpf_link__destroy(link);
	unlink(MODE_FILE);
	UEI_REPORT(skel, uei);
	sched_adaptive__destroy(skel);
	printf("Scheduler OFF, Linux is back on EEVDF.\n");
	return i ? 2 : 0;
}
