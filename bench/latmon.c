/* SPDX-License-Identifier: GPL-2.0 */
/*
 * latmon - measures how "laggy" the computer feels.
 *
 * It behaves like many small interactive programs. Each thread sleeps, asks to
 * be woken at an exact time, does a tiny piece of work and sleeps again. It
 * records two delays:
 *
 *   wakeup    woken this much later than requested (pure scheduler delay)
 *   response  requested time until the small piece of work is finished
 *
 * It does not depend on our scheduler, so the same tool measures Linux's
 * default scheduler and ours in exactly the same way.
 */
#define _GNU_SOURCE
#include <getopt.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <time.h>
#include <unistd.h>

#define NS_PER_SEC	1000000000LL

struct sample { float wakeup_us, response_us; };

struct worker {
	pthread_t thread;
	unsigned int seed;
	struct sample *samples;
	long max;
	atomic_long count;
};

static int nr_threads = 8, period_us = 10000, work_us = 200, seconds = 10;
static atomic_bool stop;

static long long now_ns(void)
{
	struct timespec ts;

	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec * NS_PER_SEC + ts.tv_nsec;
}

static long long thread_cpu_ns(void)
{
	struct timespec ts;

	clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
	return ts.tv_sec * NS_PER_SEC + ts.tv_nsec;
}

static void sleep_until(long long t)
{
	struct timespec ts = { .tv_sec = t / NS_PER_SEC, .tv_nsec = t % NS_PER_SEC };

	while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, NULL) && !stop)
		;
}

static void *worker_main(void *arg)
{
	struct worker *w = arg;
	long long due, woke, cpu_end;

	prctl(PR_SET_TIMERSLACK, 1);	/* ask for exact wakeups */
	due = now_ns() + rand_r(&w->seed) % (period_us * 1000LL);

	while (!stop) {
		long n = atomic_load(&w->count);

		sleep_until(due);
		woke = now_ns();
		cpu_end = thread_cpu_ns() + work_us * 1000LL;
		while (thread_cpu_ns() < cpu_end)
			;
		if (n < w->max) {
			w->samples[n].wakeup_us = (woke - due) / 1000.0f;
			w->samples[n].response_us = (now_ns() - due) / 1000.0f;
			atomic_store(&w->count, n + 1);
		}
		/* +-25% jitter, so that threads do not run in lockstep */
		due += period_us * 750LL + rand_r(&w->seed) % (period_us * 500LL);
		if (due < now_ns())
			due = now_ns();
	}
	return NULL;
}

static int cmp_float(const void *a, const void *b)
{
	float x = *(const float *)a, y = *(const float *)b;

	return (x > y) - (x < y);
}

static float pct(const float *sorted, long n, double p)
{
	long i = (long)(n * p / 100.0);

	return n ? sorted[i < n ? i : n - 1] : 0;
}

static bool read_word(const char *path, char *buf, size_t len)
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

/* Which scheduler is active right now? */
static void scheduler_name(char *buf, size_t len)
{
	char ops[64], mode[64];

	if (!read_word("/sys/kernel/sched_ext/root/ops", ops, sizeof(ops)))
		snprintf(buf, len, "EEVDF (Linux default)");
	else if (!strcmp(ops, "adaptive") &&
		 read_word("/run/sched_ctl.mode", mode, sizeof(mode)))
		snprintf(buf, len, "OURS: %s", mode);
	else
		snprintf(buf, len, "%s", ops);
}

/* Collect samples [from[i], count) of every worker into two sorted arrays. */
static long collect(struct worker *w, long *from, float **wake, float **resp)
{
	long n = 0, total = 0, i, j;

	for (i = 0; i < nr_threads; i++)
		total += atomic_load(&w[i].count) - from[i];
	*wake = malloc((total + 1) * sizeof(float));
	*resp = malloc((total + 1) * sizeof(float));
	if (!*wake || !*resp)
		exit(1);
	for (i = 0; i < nr_threads; i++) {
		for (j = from[i]; n < total && j < atomic_load(&w[i].count); j++, n++) {
			(*wake)[n] = w[i].samples[j].wakeup_us;
			(*resp)[n] = w[i].samples[j].response_us;
		}
		from[i] = j;
	}
	qsort(*wake, n, sizeof(float), cmp_float);
	qsort(*resp, n, sizeof(float), cmp_float);
	return n;
}

static void on_signal(int sig)
{
	(void)sig;
	stop = true;
}

static int positive(const char *arg)
{
	int v = atoi(arg);

	if (v < 1) {
		fprintf(stderr, "'%s' must be a number above zero\n", arg);
		exit(1);
	}
	return v;
}

int main(int argc, char **argv)
{
	float *wake, *resp;
	struct worker *w;
	long n, i, *live_from, *all_from;
	int opt, csv = 0, stream = 0, s;

	while ((opt = getopt(argc, argv, "t:p:w:d:csh")) != -1) {
		switch (opt) {
		case 't': nr_threads = positive(optarg); break;
		case 'p': period_us = positive(optarg); break;
		case 'w': work_us = positive(optarg); break;
		case 'd': seconds = positive(optarg); break;
		case 'c': csv = 1; break;
		case 's': stream = 1; break;
		default:
			printf("Usage: %s [-t threads] [-p period_us] [-w work_us] [-d seconds] [-c | -s]\n"
			       "  -c  print only one CSV line at the end:\n"
			       "      samples,wake p50,p95,p99,p99.9,max,response p50,p95,p99,p99.9\n"
			       "  -s  print one CSV line per second: samples,wake p50,p95,p99,max\n",
			       argv[0]);
			return opt != 'h';
		}
	}
	signal(SIGINT, on_signal);
	signal(SIGTERM, on_signal);

	w = calloc(nr_threads, sizeof(*w));
	live_from = calloc(nr_threads, sizeof(long));
	all_from = calloc(nr_threads, sizeof(long));
	if (!w || !live_from || !all_from)
		return 1;
	for (i = 0; i < nr_threads; i++) {
		w[i].seed = 1234 + i;
		w[i].max = (long)seconds * 1500000 / period_us + 100;
		w[i].samples = calloc(w[i].max, sizeof(struct sample));
		if (!w[i].samples ||
		    pthread_create(&w[i].thread, NULL, worker_main, &w[i])) {
			fprintf(stderr, "Could not start thread %ld\n", i);
			return 1;
		}
	}

	if (!csv && !stream)
		printf("%-24s %9s %9s %9s   wakeup delay P99\n",
		       "scheduler", "P50 (us)", "P99 (us)", "max (us)");
	for (s = 0; s < seconds && !stop; s++) {
		char name[80];
		int bar;

		sleep(1);
		if (csv)
			continue;
		n = collect(w, live_from, &wake, &resp);
		if (stream) {
			printf("%ld,%.1f,%.1f,%.1f,%.1f\n", n, pct(wake, n, 50),
			       pct(wake, n, 95), pct(wake, n, 99), n ? wake[n - 1] : 0);
			fflush(stdout);
			free(wake);
			free(resp);
			continue;
		}
		scheduler_name(name, sizeof(name));
		printf("%-24s %9.0f %9.0f %9.0f   ", name, pct(wake, n, 50),
		       pct(wake, n, 99), n ? wake[n - 1] : 0);
		/* one block per 250 us, at most 60 */
		for (bar = 0; bar < 60 && bar * 250 < pct(wake, n, 99); bar++)
			putchar('#');
		putchar('\n');
		fflush(stdout);
		free(wake);
		free(resp);
	}
	stop = true;
	for (i = 0; i < nr_threads; i++)
		pthread_join(w[i].thread, NULL);

	if (stream)
		return 0;
	n = collect(w, all_from, &wake, &resp);
	if (csv)
		printf("%ld,%.1f,%.1f,%.1f,%.1f,%.1f,%.1f,%.1f,%.1f,%.1f\n", n,
		       pct(wake, n, 50), pct(wake, n, 95), pct(wake, n, 99),
		       pct(wake, n, 99.9), n ? wake[n - 1] : 0, pct(resp, n, 50),
		       pct(resp, n, 95), pct(resp, n, 99), pct(resp, n, 99.9));
	else
		printf("\nTotal %ld wakeups: P50 %.0f us, P95 %.0f us, P99 %.0f us, P99.9 %.0f us\n",
		       n, pct(wake, n, 50), pct(wake, n, 95), pct(wake, n, 99), pct(wake, n, 99.9));
	return 0;
}
