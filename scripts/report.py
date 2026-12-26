#!/usr/bin/env python3
"""Turn a benchmark CSV into a summary table and a chart.

    python3 scripts/report.py results/bench_xxx.csv

Writes <name>.md and <name>.png next to the CSV. The table works without any
extra package; the chart needs matplotlib.
"""
import csv
import statistics
import sys
from pathlib import Path

LABELS = {
    "eevdf": "EEVDF (Linux default)",
    "eevdf-nice": "EEVDF, batch at nice 19",
    "naive": "V1 naive",
    "llc": "V2 per-LLC",
    "adaptive": "V3 adaptive",
}
# column, title, unit, shown decimals
METRICS = [
    ("wake_p50", "Wakeup delay P50 (latmon)", "µs", 0),
    ("wake_p99", "Wakeup delay P99 (latmon)", "µs", 0),
    ("wake_p999", "Wakeup delay P99.9 (latmon)", "µs", 0),
    ("resp_p99", "Response time P99 (latmon)", "µs", 0),
    ("schbench_p99", "Wakeup delay P99 (schbench)", "µs", 0),
    ("batch_ops", "Batch throughput (stress-ng)", "ops/s", 0),
    ("hackbench_s", "hackbench run time", "s", 2),
]
HIGHER_IS_BETTER = {"batch_ops"}
CHART = ["wake_p99", "schbench_p99", "batch_ops", "hackbench_s"]


def load(path):
    """Return (machine description, {config: {column: [one value per trial]}})."""
    lines = Path(path).read_text(encoding="utf-8").splitlines()
    machine = " ".join(l.lstrip("# ") for l in lines if l.startswith("#"))
    data = {}
    for row in csv.DictReader(l for l in lines if l and not l.startswith("#")):
        columns = data.setdefault(row["config"], {})
        for key, _, _, _ in METRICS:
            if row.get(key):
                columns.setdefault(key, []).append(float(row[key]))
    return machine, data


def write_table(path, machine, data):
    configs = list(data)
    out = [f"Machine: {machine}", "",
           "Median of all trials, with (lowest to highest). "
           "Change is against the Linux default.", "",
           "| Measurement | " + " | ".join(LABELS.get(c, c) for c in configs) + " |",
           "|---" * (len(configs) + 1) + "|"]
    for key, title, unit, digits in METRICS:
        cells = []
        base = data.get("eevdf", {}).get(key)
        for config in configs:
            values = data[config].get(key)
            if not values:
                cells.append("not measured")
                continue
            median = statistics.median(values)
            cell = f"**{median:,.{digits}f}** ({min(values):,.{digits}f} to {max(values):,.{digits}f})"
            if base and config != "eevdf":
                change = 100 * (median / statistics.median(base) - 1)
                cell += f" {change:+.0f}%"
            cells.append(cell)
        better = "higher" if key in HIGHER_IS_BETTER else "lower"
        out.append(f"| {title}, {unit}, {better} is better | " + " | ".join(cells) + " |")
    path.write_text("\n".join(out) + "\n", encoding="utf-8")
    print("\n".join(out))


def write_chart(path, machine, data):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    ink, muted, grid, axis = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
    plt.rcParams.update({"font.size": 10, "text.color": ink, "font.family": "sans-serif"})
    keys = [k for k in CHART if any(k in d for d in data.values())]
    configs = list(data)
    fig, axes = plt.subplots(2, 2, figsize=(11, 6.4), facecolor="white")
    for ax in axes.flat[len(keys):]:
        ax.remove()
    for ax, key in zip(axes.flat, keys):
        _, title, unit, digits = next(m for m in METRICS if m[0] == key)
        top = max(max(d.get(key, [0])) for d in data.values())
        for row, config in enumerate(configs):
            values = data[config].get(key)
            if not values:
                continue
            median = statistics.median(values)
            ax.barh(row, median, height=0.5, zorder=2,
                    color="#257de0" if config == "adaptive" else axis)
            ax.plot([min(values), max(values)], [row, row], color=muted, lw=1.2, zorder=3)
            ax.text(max(values) + top * 0.02, row, f"{median:,.{digits}f}", va="center", color=ink)
        better = "higher" if key in HIGHER_IS_BETTER else "lower"
        ax.set_title(f"{title}, {unit}\n", loc="left", fontsize=11, fontweight="bold")
        ax.text(0, 1.03, f"{better} is better", transform=ax.transAxes, color=muted)
        ax.set_yticks(range(len(configs)), [LABELS.get(c, c) for c in configs])
        ax.invert_yaxis()
        ax.set_xlim(0, top * 1.18)
        ax.grid(axis="x", color=grid, lw=0.8, zorder=0)
        ax.tick_params(colors=muted, length=0)
        for label in ax.get_yticklabels():
            label.set_color(ink)
        for side in ("top", "right", "bottom"):
            ax.spines[side].set_visible(False)
        ax.spines["left"].set_color(axis)
    trials = max(len(v) for d in data.values() for v in d.values())
    fig.text(0.01, 0.01, f"Bar = median of {trials} trials, thin line = lowest to highest. {machine}",
             color=muted, fontsize=8)
    fig.tight_layout(rect=(0, 0.03, 1, 1), h_pad=2.5, w_pad=3)
    fig.savefig(path, dpi=160)
    print(f"\nChart: {path}")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    source = Path(sys.argv[1])
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    machine, data = load(source)
    if not data:
        sys.exit(f"No results in {source}")
    write_table(source.with_suffix(".md"), machine, data)
    try:
        write_chart(source.with_suffix(".png"), machine, data)
    except ImportError:
        print("\nNo chart: matplotlib is missing (sudo apt install python3-matplotlib)")


if __name__ == "__main__":
    main()
