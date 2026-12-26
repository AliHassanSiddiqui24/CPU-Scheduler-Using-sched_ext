Machine: kernel 7.0.0-43-generic, 4 CPUs, 13th Gen Intel(R) Core(TM) i7-1355U, QEMU/KVM virtual machine

Median of all trials, with (lowest to highest). Change is against the Linux default.

| Measurement | EEVDF (Linux default) | EEVDF, batch at nice 19 | V1 naive | V2 per-LLC | V3 adaptive |
|---|---|---|---|---|---|
| Wakeup delay P50 (latmon), µs, lower is better | **42** (38 to 87) | **36** (34 to 41) -14% | **1,978** (1,228 to 3,158) +4609% | **2,125** (1,990 to 2,375) +4959% | **78** (76 to 87) +85% |
| Wakeup delay P99 (latmon), µs, lower is better | **3,241** (3,133 to 3,815) | **1,334** (960 to 2,613) -59% | **19,936** (19,892 to 20,096) +515% | **5,680** (5,598 to 5,726) +75% | **793** (528 to 3,655) -76% |
| Wakeup delay P99.9 (latmon), µs, lower is better | **4,341** (4,205 to 7,316) | **2,982** (2,900 to 8,469) -31% | **20,518** (20,383 to 25,804) +373% | **5,978** (5,880 to 6,004) +38% | **1,791** (1,316 to 8,925) -59% |
| Response time P99 (latmon), µs, lower is better | **3,450** (3,345 to 4,182) | **1,687** (1,240 to 2,827) -51% | **20,141** (20,096 to 20,301) +484% | **5,881** (5,800 to 5,944) +70% | **1,155** (899 to 3,962) -67% |
| Wakeup delay P99 (schbench), µs, lower is better | **1,001** (999 to 1,013) | **1,019** (811 to 1,270) +2% | **216** (148 to 264) -78% | **206** (202 to 222) -79% | **97** (90 to 109) -90% |
| Batch throughput (stress-ng), ops/s, higher is better | **3,436** (3,251 to 3,856) | **3,505** (3,298 to 3,957) +2% | **3,386** (3,355 to 3,764) -1% | **3,446** (3,439 to 3,564) +0% | **3,376** (3,358 to 3,425) -2% |
| hackbench run time, s, lower is better | **0.56** (0.31 to 0.62) | **0.57** (0.52 to 0.63) +3% | **0.55** (0.52 to 0.63) -1% | **0.58** (0.56 to 0.64) +5% | **0.60** (0.54 to 0.83) +8% |
