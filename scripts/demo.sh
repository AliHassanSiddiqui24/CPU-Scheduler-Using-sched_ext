#!/bin/bash
# Live demo for the viva: one window, the scheduler is switched under full
# load while latmon keeps measuring. Usage: sudo bash scripts/demo.sh
cd "$(dirname "$0")/.." || exit 1
BIN=${BIN:-build}
STEP=${STEP:-8}		# seconds per scheduler
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
[ -x "$BIN/sched_ctl" ] || { echo "Run 'make' first."; exit 1; }
trap 'jobs -p | xargs -r kill 2>/dev/null; wait 2>/dev/null; echo; echo "Demo over, Linux default scheduler is active."' EXIT

# Wait one step. The numbers only mean something while the heavy jobs run and
# the machine itself keeps up, so stop the demo if either is not the case.
step() {
	local begin=$SECONDS late
	sleep "$STEP"
	late=$((SECONDS - begin - STEP))
	if [ $late -gt 3 ]; then
		echo; echo "INVALID: this machine froze for about $late s under load, before or while"
		echo "$1 was measured. This is a problem of the (virtual) machine."
		echo "Do not use these numbers."
		exit 2
	fi
	if ! kill -0 $load 2>/dev/null; then
		echo; echo "INVALID: the background load stopped early. Do not use these numbers."
		exit 2
	fi
}

jobs_n=$(($(nproc) * 2))
echo "Background load: $jobs_n heavy jobs on $(nproc) CPUs. The bar shows lag, shorter is better."
echo
# The time limit is a safety net in case the machine becomes unusable.
stress-ng --cpu $jobs_n --cpu-method matrixprod -t $((STEP * 6 + 5)) > /dev/null 2>&1 & load=$!
"$BIN/latmon" -d $((STEP * 5)) & lat=$!
step "EEVDF"
for mode in naive llc adaptive; do
	"$BIN/sched_ctl" -q -m $mode > /dev/null 2>&1 & ctl=$!
	step "$mode"
	kill $ctl; wait $ctl 2>/dev/null
done
step "EEVDF"
wait $lat
