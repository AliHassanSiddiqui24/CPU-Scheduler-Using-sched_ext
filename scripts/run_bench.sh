#!/bin/bash
# Measures Linux's default scheduler against ours and writes one CSV line per
# run. Then: python3 scripts/report.py results/<file>.csv
#
#   sudo scripts/run_bench.sh                 5 trials, about 9 minutes
#   sudo TRIALS=1 scripts/run_bench.sh        quick look, about 2 minutes
#
# Load: twice as many batch jobs as CPUs (stress-ng) plus latmon, which acts
# like 8 small interactive programs. Configurations:
#   eevdf       Linux default
#   eevdf-nice  Linux default, batch jobs started with "nice -n 19"
#   naive, llc, adaptive   our versions 1, 2 and 3
cd "$(dirname "$0")/.." || exit 1
BIN=${BIN:-build}
TRIALS=${TRIALS:-5}
SECS=${SECS:-6}
CONFIGS=${CONFIGS:-eevdf eevdf-nice naive llc adaptive}
OUT=${OUT:-results/bench_$(date +%Y%m%d_%H%M%S).csv}
STATE=/sys/kernel/sched_ext/state
TMP=$(mktemp -d)

[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
[ -x "$BIN/sched_ctl" ] || { echo "Run 'make' first."; exit 1; }
for tool in stress-ng hackbench; do
	command -v $tool > /dev/null || { echo "$tool is missing, run scripts/setup.sh"; exit 1; }
done
[ "$(cat $STATE 2>/dev/null)" = disabled ] || { echo "Needs sched_ext, with no scheduler loaded."; exit 1; }
trap 'jobs -p | xargs -r kill 2>/dev/null; wait 2>/dev/null; rm -rf "$TMP"' EXIT

# Fixed CPU speed gives steadier results. Virtual machines cannot do this.
for g in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do
	[ -w "$g" ] && echo performance > "$g" 2>/dev/null
done

ncpu=$(nproc)
batch() {	# batch SECONDS: the heavy background jobs
	$prefix stress-ng --cpu $((ncpu * 2)) --cpu-method matrixprod -t "$1" --metrics > "$TMP/stress" 2>&1 &
	batch_pid=$!
	sleep 1
}

run_one() {	# run_one CONFIG TRIAL
	local ctl= prefix= sch=, begin late
	case $1 in
	eevdf) ;;
	eevdf-nice) prefix="nice -n 19" ;;
	*)	"$BIN/sched_ctl" -m "$1" > "$TMP/ctl" 2>&1 & ctl=$!
		for _ in $(seq 50); do [ "$(cat $STATE)" = enabled ] && break; sleep 0.1; done ;;
	esac

	batch $((SECS + 2))
	begin=$SECONDS
	lat=$("$BIN/latmon" -c -d "$SECS")
	late=$((SECONDS - begin - SECS))
	wait $batch_pid
	ops=$(awk '$4 == "cpu" && $5 + 0 > 0 {print $9}' "$TMP/stress")

	if [ -x "$BIN/schbench" ]; then
		batch $((SECS + 2))
		"$BIN/schbench" -m 2 -t 2 -n 1 -F 16 -r "$SECS" > "$TMP/sch" 2>&1
		wait $batch_pid
		sch=$(awk '/^Wakeup Latencies/ {on = 1; p50 = p99 = ""} /^Request Latencies/ {on = 0}
			on && /50.0th:/ {sub(/.*50.0th: */, ""); p50 = $1}
			on && /99.0th:/ {sub(/.*99.0th: */, ""); p99 = $1}
			END {print p50 "," p99}' "$TMP/sch")
	fi
	hack=$(hackbench -g 4 -l 500 | awk '/^Time:/ {print $2}')

	if [ -n "$ctl" ]; then
		# Results only count if our scheduler was active the whole time.
		if [ "$(cat $STATE)" != enabled ]; then
			echo "$1 was removed by the kernel during the test:"; cat "$TMP/ctl"; return
		fi
		kill -INT $ctl; wait $ctl
	fi
	if [ $late -gt 3 ]; then
		echo "$1 trial $2 left out: the whole machine froze for about $late s"
		return
	fi
	echo "$1,$2,$lat,$ops,$sch,$hack" | tee -a "$OUT"
}

mkdir -p "$(dirname "$OUT")"
echo "# kernel $(uname -r), $ncpu CPUs, $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2- | xargs), virtual machine: $(systemd-detect-virt 2>/dev/null || echo unknown)" > "$OUT"
echo "config,trial,samples,wake_p50,wake_p95,wake_p99,wake_p999,wake_max,resp_p50,resp_p95,resp_p99,resp_p999,batch_ops,schbench_p50,schbench_p99,hackbench_s" | tee -a "$OUT"
# Take turns instead of 5x the same, so slow drift (heat, other programs) hits
# every configuration equally.
for trial in $(seq "$TRIALS"); do
	for config in $CONFIGS; do run_one "$config" "$trial"; done
done
echo "Saved: $OUT"
