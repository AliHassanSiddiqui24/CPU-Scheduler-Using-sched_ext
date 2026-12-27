# Adaptive Linux CPU Scheduler (sched_ext + eBPF)

A CPU scheduler that plugs into a running Linux kernel. It recognises short,
urgent tasks and runs them ahead of heavy background jobs without starving
those jobs. Operating Systems Lab project, UET Lahore.

New here? Start with [GUIDE.md](GUIDE.md) (Roman Urdu, for beginners).
Design and measurements: [docs/REPORT.md](docs/REPORT.md).

## Presentation page

Double-click `start-ui.cmd` on Windows, or run `bash ui/start.sh` and open
http://127.0.0.1:8765. With Docker running, the page controls a real Linux 7.0
machine: plug a version in, pull it out, overload it, crash it. Without Docker
it plays back a recorded run.

After changing the code or the benchmark, run `python3 ui/build_data.py`;
`python3 ui/record.py` makes a new recording.

## Requirements

Linux 6.12 or newer with `CONFIG_SCHED_CLASS_EXT=y`. Developed on Ubuntu 26.04
with kernel 7.0.

## Quick start

```bash
bash scripts/setup.sh              # install tools and build
sudo ./build/sched_ctl             # switch it on, Ctrl+C switches it off
sudo bash tests/run_tests.sh         # safety and correctness checks
sudo bash scripts/demo.sh           # live comparison, about 40 seconds
sudo bash scripts/run_bench.sh       # full benchmark, about 9 minutes
python3 scripts/report.py results/<file>.csv
```

`sched_ctl -m` selects the version: `fifo`, `naive`, `llc` or `adaptive`
(default). `sched_ctl -h` lists all options.

## Testing without a Linux machine

`testvm/run.sh '<command>'` compiles the project, boots Ubuntu's 7.0 kernel in
QEMU inside Docker and runs the command there. Build the image once with
`docker build -t osproject-testvm testvm`.

## License

GPL-2.0, which the kernel requires for sched_ext schedulers. `include/scx/` is
copied unchanged from Linux v7.0, `tools/sched_ext/include/scx/`.
