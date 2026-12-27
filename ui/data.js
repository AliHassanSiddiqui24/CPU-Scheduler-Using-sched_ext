// Made by build_data.py, do not edit.
window.CODE = {
 "runnable": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 464,
  "text": "void BPF_STRUCT_OPS(adaptive_runnable, struct task_struct *p, u64 enq_flags)\n{\n        struct task_ctx *tctx = get_tctx(p);\n\n        if (tctx)\n                tctx->wait_start = scx_bpf_now();\n}"
 },
 "pick_naive": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 236,
  "text": "        if (mode <= MODE_NAIVE) {\n                /* Topology-blind: the old CPU if idle, else any idle CPU. */\n                if (bpf_cpumask_test_cpu(prev_cpu, p->cpus_ptr) &&\n                    scx_bpf_test_and_clear_cpu_idle(prev_cpu)) {\n                        *is_idle = true;\n                        return prev_cpu;\n                }\n                cpu = scx_bpf_pick_idle_cpu(p->cpus_ptr, 0);\n                *is_idle = cpu >= 0;\n                return cpu >= 0 ? cpu : prev_cpu;"
 },
 "pick_llc": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 264,
  "text": "         * The kernel's helper already knows about Hyper-Threading and L3: it\n         * prefers a fully idle core, then the old CPU, then the same L3 group.\n         */\n        return scx_bpf_select_cpu_dfl(p, prev_cpu, wake_flags, is_idle);"
 },
 "interactive": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 179,
  "text": "static __always_inline bool is_interactive(const struct task_ctx *tctx)\n{\n        u64 burst = tctx->burst > tctx->avg_burst ? tctx->burst : tctx->avg_burst;\n\n        return burst < interactive_burst_ns && tctx->util < interactive_util_max;\n}"
 },
 "enqueue_naive": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 378,
  "text": "                scx_bpf_dsq_insert(p, is_interactive(tctx) ? DSQ_VIP : DSQ_BATCH,\n                                   slice_for(tctx), enq_flags);\n                return;"
 },
 "deadline": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 305,
  "text": "        /* A long sleep must not be saved up as unlimited credit. */\n        if (enq_flags & SCX_ENQ_WAKEUP) {\n                earliest = vtime_now - (interactive ? sleep_credit_ns : 0);\n                if (time_before(tctx->vruntime, earliest))\n                        tctx->vruntime = earliest;\n        }\n\n        request = interactive ? tctx->avg_burst : batch_slice_ns;\n        tctx->deadline = tctx->vruntime + scale_by_weight(p, request);"
 },
 "slice": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 192,
  "text": "static __always_inline u64 slice_for(const struct task_ctx *tctx)\n{\n        if (mode <= MODE_NAIVE)\n                return SCX_SLICE_DFL;           /* the kernel's default, 20 ms */\n        if (is_interactive(tctx))\n                return interactive_burst_ns;\n        return batch_slice_ns;\n}"
 },
 "preempt": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 329,
  "text": "        bpf_for(i, 0, nr_cpus) {\n                cctx = get_cctx(i);\n                if (!cctx || !cctx->runs_batch || llc_of(i) != llc)\n                        continue;\n                if (time_delta(now, cctx->run_start) < (s64)min_run_ns ||\n                    time_delta(now, cctx->last_kick) < (s64)min_run_ns)\n                        continue;                               /* guard 1 */\n                if (!time_before(latest, cctx->deadline))\n                        continue;\n                if (!bpf_cpumask_test_cpu(i, p->cpus_ptr))\n                        continue;\n                latest = cctx->deadline;\n                victim = i;\n        }\n\n        cctx = get_cctx(victim);\n        if (!cctx)\n                return;\n        cctx->last_kick = now;\n        stat_inc(STAT_PREEMPT);\n        scx_bpf_kick_cpu(victim, SCX_KICK_PREEMPT);"
 },
 "dispatch_naive": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 443,
  "text": "                /* Strict priority. This is what lets batch tasks starve. */\n                if (!scx_bpf_dsq_move_to_local(DSQ_VIP))\n                        scx_bpf_dsq_move_to_local(DSQ_BATCH);"
 },
 "dispatch_llc": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 449,
  "text": "        /* Our own L3 group first: its data is still in our cache. */\n        if (scx_bpf_dsq_move_to_local(llc))\n                return;"
 },
 "measure": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 527,
  "text": "        tctx->vruntime += scale_by_weight(p, ran);\n        tctx->burst += ran;\n        tctx->win_run += ran;"
 },
 "average": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 540,
  "text": "        /* Going to sleep: the burst is complete, add it to the average. */\n        if (!runnable) {\n                tctx->avg_burst = ewma(tctx->avg_burst, tctx->burst);\n                tctx->burst = 0;\n        }"
 },
 "ops": {
  "file": "src/sched_adaptive.bpf.c",
  "line": 619,
  "text": "SCX_OPS_DEFINE(adaptive_ops,\n               .select_cpu      = (void *)adaptive_select_cpu,\n               .enqueue         = (void *)adaptive_enqueue,\n               .dispatch        = (void *)adaptive_dispatch,\n               .tick            = (void *)adaptive_tick,\n               .runnable        = (void *)adaptive_runnable,\n               .running         = (void *)adaptive_running,\n               .stopping        = (void *)adaptive_stopping,\n               .init_task       = (void *)adaptive_init_task,\n               .enable          = (void *)adaptive_enable,\n               .init            = (void *)adaptive_init,\n               .exit            = (void *)adaptive_exit,\n               .timeout_ms      = 5000,\n               .name            = \"adaptive\");"
 },
 "tune": {
  "file": "src/sched_ctl.c",
  "line": 283,
  "text": "static unsigned long long tune_guard(unsigned long long guard_us, double p99, double target_us)\n{\n        if (p99 < 0)\n                return guard_us;\n        if (p99 > target_us)\n                guard_us = guard_us * 3 / 4;\n        else if (p99 < target_us / 2)\n                guard_us = guard_us * 5 / 4;\n        if (guard_us < GUARD_MIN_US)\n                guard_us = GUARD_MIN_US;\n        if (guard_us > GUARD_MAX_US)\n                guard_us = GUARD_MAX_US;\n        return guard_us;\n}"
 }
};
window.BENCH = {"machine": "kernel 7.0.0-43-generic, 4 CPUs, 13th Gen Intel(R) Core(TM) i7-1355U, QEMU/KVM virtual machine", "configs": {"eevdf": {"wake_p50": [62.8, 86.7, 40.4, 38.5, 42.0], "wake_p99": [3334.0, 3814.8, 3133.0, 3228.5, 3241.4], "batch_ops": [3855.86, 3251.2, 3455.77, 3328.32, 3435.88], "hackbench_s": [0.619, 0.596, 0.555, 0.528, 0.311]}, "eevdf-nice": {"wake_p50": [41.2, 38.2, 33.8, 34.4, 36.1], "wake_p99": [2612.9, 1576.7, 960.2, 1322.5, 1333.6], "batch_ops": [3957.26, 3297.76, 3404.14, 3504.9, 3727.57], "hackbench_s": [0.548, 0.571, 0.629, 0.515, 0.62]}, "naive": {"wake_p50": [2012.4, 3157.7, 1227.9, 1877.9, 1977.8], "wake_p99": [19892.2, 20095.7, 19936.2, 19921.0, 20017.2], "batch_ops": [3764.39, 3355.09, 3414.32, 3372.8, 3385.93], "hackbench_s": [0.552, 0.631, 0.587, 0.535, 0.524]}, "llc": {"wake_p50": [1989.7, 2124.8, 1994.7, 2374.8, 2350.9], "wake_p99": [5642.8, 5693.2, 5598.3, 5679.5, 5726.3], "batch_ops": [3545.16, 3440.37, 3438.9, 3564.2, 3445.61], "hackbench_s": [0.56, 0.641, 0.578, 0.606, 0.58]}, "adaptive": {"wake_p50": [77.5, 85.0, 87.1, 76.4, 75.5], "wake_p99": [918.2, 793.3, 3655.2, 677.0, 527.9], "batch_ops": [3358.9, 3398.89, 3358.31, 3425.23, 3376.2], "hackbench_s": [0.826, 0.601, 0.6, 0.549, 0.538]}}};
