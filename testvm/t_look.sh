# Quick look: latency and batch throughput of every mode under heavy load.
D=${D:-5}
echo "mode      | samples, wake p50,p95,p99,p99.9,max, resp p50,p95,p99,p99.9 | stress bogo-ops/s"
for m in ${MODES:-eevdf naive llc adaptive}; do
	pid=
	[ $m = eevdf ] || { /out/sched_ctl -m $m > /tmp/$m.log 2>&1 & pid=$!; sleep 1; }
	stress-ng --cpu $((2 * $(nproc))) --cpu-method matrixprod -t $((D + 2)) --metrics > /tmp/s 2>&1 &
	spid=$!; sleep 1
	r=$(/out/latmon -c -d $D)
	wait $spid
	echo "$m | $r | $(awk '$4=="cpu" && $5+0>0 {print $9}' /tmp/s)"
	[ -z "$pid" ] || { kill -INT $pid; wait $pid; grep -E "EXIT" /tmp/$m.log | grep -v "user space"; tail -5 /tmp/$m.log | head -3; }
done
