#!/usr/bin/env python3
"""Write data.js: the code excerpts and benchmark numbers shown on the page.

    python3 ui/build_data.py

Run it again after changing src/, testvm/Dockerfile or results/bench.csv, so
the page never shows old code or old line numbers.
"""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BPF, CTL, DOCKERFILE = "src/sched_adaptive.bpf.c", "src/sched_ctl.c", "testvm/Dockerfile"

# name: (file, first line contains, last line contains)
CODE = {
    "runnable": (BPF, "void BPF_STRUCT_OPS(adaptive_runnable", "}"),
    "pick_naive": (BPF, "if (mode <= MODE_NAIVE) {", "return cpu >= 0"),
    "pick_llc": (BPF, "* The kernel's helper already knows", "return scx_bpf_select_cpu_dfl"),
    "interactive": (BPF, "static __always_inline bool is_interactive", "}"),
    "enqueue_naive": (BPF, "scx_bpf_dsq_insert(p, is_interactive(tctx)", "return;"),
    "deadline": (BPF, "/* A long sleep must not be saved", "tctx->deadline = tctx->vruntime"),
    "slice": (BPF, "static __always_inline u64 slice_for", "return batch_slice_ns;\n}"),
    "preempt": (BPF, "bpf_for(i, 0, nr_cpus) {", "scx_bpf_kick_cpu(victim"),
    "dispatch_naive": (BPF, "/* Strict priority.", "scx_bpf_dsq_move_to_local(DSQ_BATCH)"),
    "dispatch_llc": (BPF, "/* Our own L3 group first", "return;"),
    "measure": (BPF, "tctx->vruntime += scale_by_weight(p, ran)", "tctx->win_run += ran"),
    "average": (BPF, "/* Going to sleep: the burst", "tctx->burst = 0;\n\t}"),
    "ops": (BPF, "SCX_OPS_DEFINE(adaptive_ops", '.name'),
    "tune": (CTL, "static unsigned long long tune_guard", "return guard_us;\n}"),
}


def excerpt(path, first, last):
    text = (ROOT / path).read_text(encoding="utf-8")
    begin = text.index(first)
    end = text.index(last, begin + len(first)) + len(last)
    begin = text.rindex("\n", 0, begin) + 1
    end = text.find("\n", end)
    return {"file": path, "line": text.count("\n", 0, begin) + 1,
            "text": text[begin:end].expandtabs(8)}


def benchmark():
    lines = (ROOT / "results/bench.csv").read_text(encoding="utf-8").splitlines()
    data = {}
    for row in csv.DictReader(line for line in lines if not line.startswith("#")):
        columns = data.setdefault(row.pop("config"), {})
        for key in ("wake_p50", "wake_p99", "batch_ops", "hackbench_s"):
            columns.setdefault(key, []).append(float(row[key]))
    return {"machine": lines[0].lstrip("# "), "configs": data}


def main():
    code = {name: excerpt(*where) for name, where in CODE.items()}
    out = ROOT / "ui/data.js"
    out.write_text("// Made by build_data.py, do not edit.\n"
                   f"window.CODE = {json.dumps(code, indent=1)};\n"
                   f"window.BENCH = {json.dumps(benchmark())};\n", encoding="utf-8", newline="\n")
    print(f"{out.relative_to(ROOT)}: {len(code)} excerpts")


if __name__ == "__main__":
    main()
