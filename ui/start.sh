#!/bin/bash
# Starts the dashboard container. start-ui.cmd calls this on Windows.
set -eu
export MSYS_NO_PATHCONV=1
here=$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))
docker rm -f osproject-ui > /dev/null 2>&1 || true
exec docker run -d --rm --name osproject-ui --privileged -p 127.0.0.1:8765:8765 \
    -v /lib/modules:/wsl/lib/modules:ro -v /dev:/dev -v "$here:/proj:ro" \
    -v osproject-build:/out osproject-testvm bash -c '
	[ -e /dev/kvm ] || modprobe -d /wsl kvm_intel 2>/dev/null || modprobe -d /wsl kvm_amd
	exec python3 -u /proj/ui/server.py'
