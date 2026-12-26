# Which batch slice and preemption guard work best? Each combination: D seconds.
D=${D:-4}
stress-ng --cpu $((2 * $(nproc))) --cpu-method matrixprod -t 100 > /dev/null 2>&1 &
echo "slice guard | samples, wake p50,p95,p99,p99.9,max, resp..."
for c in $COMBOS; do
	/out/sched_ctl -m adaptive -s ${c%/*} -g ${c#*/} > /tmp/l 2>&1 & pid=$!; sleep 1
	a=$(awk '/^ctxt/{print $2}' /proc/stat); r=$(/out/latmon -c -d $D); b=$(awk '/^ctxt/{print $2}' /proc/stat)
	echo "$c | $(echo $r | cut -d, -f1-6) | switches/s $(((b - a) / D))"
	kill -INT $pid; wait $pid
done
pkill stress-ng
