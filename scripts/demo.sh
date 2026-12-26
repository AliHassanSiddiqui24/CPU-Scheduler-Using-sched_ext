#!/bin/bash
# Live demo for the viva: one window, the scheduler is switched under full
# load while latmon keeps measuring. Usage: sudo scripts/demo.sh
cd "$(dirname "$0")/.." || exit 1
BIN=${BIN:-build}
STEP=${STEP:-8}		# seconds per scheduler
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
[ -x "$BIN/sched_ctl" ] || { echo "Run 'make' first."; exit 1; }
trap 'jobs -p | xargs -r kill -INT 2>/dev/null; wait 2>/dev/null; echo; echo "Demo over, Linux default scheduler is active."' EXIT

jobs_n=$(($(nproc) * 2))
echo "Background load: $jobs_n heavy jobs on $(nproc) CPUs. The bar shows lag, shorter is better."
echo
stress-ng --cpu $jobs_n --cpu-method matrixprod -t $((STEP * 6)) > /dev/null 2>&1 &
"$BIN/latmon" -d $((STEP * 5)) & lat=$!
sleep "$STEP"
for mode in naive llc adaptive; do
	"$BIN/sched_ctl" -q -m $mode > /dev/null 2>&1 & ctl=$!
	sleep "$STEP"
	kill -INT $ctl; wait $ctl
done
wait $lat
