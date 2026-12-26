#!/bin/bash
# Compile the project, boot Ubuntu's 7.0 kernel in QEMU inside Docker, and run
# one command in it as root. The project is at /proj, the programs at /out.
#   testvm/run.sh '/out/sched_ctl -t'
# SMP sets the (fake) CPU layout, MEM the memory:
#   SMP='8,sockets=2,cores=2,threads=2' testvm/run.sh ...
set -eu
export MSYS_NO_PATHCONV=1
here=$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))
SMP=${SMP:-4}
MEM=${MEM:-1024M}
LIMIT=${LIMIT:-60}	# stop the machine after this many seconds

exec docker run --rm --privileged -e SMP="$SMP" -e MEM="$MEM" -e LIMIT="$LIMIT" -e CMD="$1" \
    -v /lib/modules:/wsl/lib/modules:ro -v /dev:/dev -v "$here:/proj:ro" \
    -v osproject-build:/out osproject-testvm bash -c '
	# QEMU needs hardware help (KVM). Loading it only affects Docker'"'"'s own
	# small Linux VM and is undone when Docker restarts.
	[ -e /dev/kvm ] || modprobe -d /wsl kvm_intel 2>/dev/null || modprobe -d /wsl kvm_amd
	flock /out/.lock make -s BUILD=/out BTF=/opt/vmlinux.btf || exit 1
	printf "%s\n" "$CMD" > /tmp/cmd.sh
	timeout "$LIMIT" vng --run 7.0.0-43-generic --user root --cwd /proj \
	    --memory "$MEM" --cpus "$SMP" --rw --exec "bash /tmp/cmd.sh"'
