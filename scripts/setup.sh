#!/bin/bash
# One-time setup inside the Ubuntu VM: checks the kernel, installs the tools
# and builds the project. Run it as your normal user: bash scripts/setup.sh
set -e
cd "$(dirname "$0")/.."

echo "1/3  Checking the kernel: $(uname -r)"
if [ ! -d /sys/kernel/sched_ext ]; then
	echo "This kernel has no sched_ext. Linux 6.12 or newer is needed:"
	echo "  sudo apt update && sudo apt full-upgrade    then restart the VM"
	exit 1
fi
echo "     sched_ext is available."

echo "2/3  Installing tools (asks for your Ubuntu password)"
sudo apt-get update -qq
sudo apt-get install -y clang llvm gcc make git libbpf-dev libelf-dev zlib1g-dev \
	bpftool stress-ng rt-tests python3-matplotlib

echo "3/3  Building"
make
make schbench || echo "schbench could not be built (no internet?). The benchmark works without it."
echo
echo "Done. Try:  sudo ./build/sched_ctl"
