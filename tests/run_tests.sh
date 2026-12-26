#!/bin/bash
# Checks that the scheduler is correct and safe. Speed is measured by
# scripts/run_bench.sh instead.
#
#   sudo tests/run_tests.sh              run everything (about 1.5 minutes)
#   sudo tests/run_tests.sh kill swap    run only these tests
#
# Tests: options modes kill swap starvation topology stress
cd "$(dirname "$0")/.." || exit 1
BIN=${BIN:-build}
CTL=$BIN/sched_ctl
STATE=/sys/kernel/sched_ext/state
LOG=$(mktemp -d)
passed=0 failed=0

[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
[ -x "$CTL" ] || { echo "Run 'make' first."; exit 1; }
[ "$(cat $STATE 2>/dev/null)" = disabled ] || { echo "Needs sched_ext, with no scheduler loaded."; exit 1; }
trap 'jobs -p | xargs -r kill 2>/dev/null; wait 2>/dev/null; rm -rf "$LOG"' EXIT

check() {	# check "description" command...
	local what=$1; shift
	if "$@"; then echo "  PASS  $what"; passed=$((passed + 1))
	else echo "  FAIL  $what"; failed=$((failed + 1)); fi
}
is_state() { [ "$(cat $STATE)" = "$1" ]; }
start() {	# start the scheduler with these options, wait until it is on
	"$CTL" "$@" > "$LOG/ctl" 2>&1 & ctl=$!
	for _ in $(seq 50); do is_state enabled && return 0; sleep 0.1; done
	cat "$LOG/ctl"; return 1
}
stop() { kill -INT $ctl 2>/dev/null; wait $ctl; }
clean_exit() { grep -q "unregistered from user space" "$LOG/ctl"; }
exec 9<> <(:)	# never has any data, see "read -t" below
cpu_ticks() { awk '{print $14 + $15}' "/proc/$1/stat"; }

t_options() {
	echo "options: wrong input is refused"
	check "unknown mode"        eval '! $CTL -m banana > /dev/null 2>&1'
	check "slice out of range"  eval '! $CTL -s 5 > /dev/null 2>&1'
	check "slice not a number"  eval '! $CTL -s 5x > /dev/null 2>&1'
	check "bad CPU list"        eval '! $CTL -t -p 0-9999 > /dev/null 2>&1'
	check "scheduler still off" is_state disabled
}

t_modes() {
	echo "modes: each version switches on and off cleanly"
	for m in fifo naive llc adaptive; do
		check "$m on" start -m $m; sleep 1
		stop; check "$m off, clean exit" eval 'clean_exit && is_state disabled'
	done
}

t_kill() {
	echo "kill: a crashed control program must not break Linux"
	start -m adaptive
	kill -9 $ctl; wait $ctl 2>/dev/null; sleep 0.5
	check "back on EEVDF after kill -9" is_state disabled
}

t_swap() {
	echo "swap: 12 live switches while all CPUs are busy"
	stress-ng --cpu $(($(nproc) * 2)) -t 60 > /dev/null 2>&1 & s=$!
	ok=1
	for i in 1 2 3 4; do for m in naive llc adaptive; do
		start -m $m || ok=0; stop; clean_exit || ok=0
	done; done
	check "every switch clean" [ $ok = 1 ]
	check "the workload survived" kill -0 $s
	kill $s; wait $s
}

# More urgent work than the CPUs can handle, plus one batch task. With strict
# priority the batch task never runs; with virtual deadlines it must.
t_starvation() {
	echo "starvation: batch work must progress even when urgent tasks fill all CPUs"
	for m in naive adaptive; do
		start -m $m -w 4000
		"$BIN/latmon" -c -t $(($(nproc) * 20)) -p 5000 -w 500 -d 60 > /dev/null & l=$!; sleep 1
		sh -c 'while :; do :; done' & b=$!; sleep 1
		before=$(cpu_ticks $b); sleep 6; ran=$(($(cpu_ticks $b) - before))
		kill $b; wait $b 2>/dev/null
		if [ $m = naive ]; then
			check "naive starves it, watchdog removes the scheduler" \
				eval 'is_state disabled && grep -q "stall" "$LOG/ctl"'
		else
			check "adaptive stays loaded" is_state enabled
			check "adaptive gives it CPU time ($ran ticks in 6 s)" [ $ran -gt 5 ]
		fi
		kill $l; wait $l 2>/dev/null; stop 2>/dev/null
	done
}

t_topology() {
	echo "topology: P-core preference and work stealing"
	n=$(nproc); first=$((n / 2))
	if [ $n -lt 4 ]; then echo "  SKIP  needs 4 CPUs"; return; fi
	# Pretend the second half are P-cores. Light urgent load must move there.
	start -m adaptive -p $first-$((n - 1))
	"$BIN/latmon" -c -t 2 -p 5000 -w 300 -d 30 > /dev/null & l=$!; sleep 2
	big=0 all=0
	for _ in $(seq 100); do
		for t in /proc/$l/task/[0-9]*; do
			[ "${t##*/}" = $l ] && continue		# the main thread only sleeps
			read -r line < "$t/stat"
			set -- ${line##*) }			# field 37 from here: last CPU
			all=$((all + 1)); [ "${37}" -ge $first ] && big=$((big + 1))
		done
		read -rt 0.02 -u 9			# sleep without starting a program
	done
	kill $l; wait $l; stop
	check "urgent tasks on P-cores: $big of $all samples" \
		[ $all -ge 200 -a $((big * 100)) -ge $((all * 90)) ]

	if "$CTL" -t | grep -q "L3 groups: 1 "; then
		echo "  SKIP  work stealing needs a CPU with 2 or more L3 groups"; return
	fi
	start -m llc; stress-ng --cpu $((n + 3)) -t 5 > /dev/null 2>&1; stop
	stolen=$(awk -F'|' 'NF==4 {split($4,a," "); s+=a[3]} END {print s+0}' "$LOG/ctl")
	check "work stolen between L3 groups: $stolen times" [ "$stolen" -gt 0 ]
}

t_stress() {
	echo "stress: hostile workloads must not get the scheduler thrown out"
	for m in naive llc adaptive; do
		start -m $m
		stress-ng --fork 2 --yield 2 --switch 2 --affinity 2 --futex 2 --pthread 2 \
			--cpu 2 --timer 1 --iomix 1 --temp-path /tmp -t 6 > "$LOG/s" 2>&1
		hackbench -g 4 -l 400 > /dev/null 2>&1; h=$?
		check "$m survived" eval 'is_state enabled && [ $h = 0 ]'
		stop; check "$m clean exit" clean_exit || cat "$LOG/ctl"
	done
}

for t in ${*:-options modes kill swap starvation topology stress}; do
	declare -F "t_$t" > /dev/null || { echo "No such test: $t"; exit 1; }
	"t_$t"
done
echo; echo "$passed passed, $failed failed"
[ $failed = 0 ]
