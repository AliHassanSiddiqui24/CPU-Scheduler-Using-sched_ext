# Test machine for the scheduler: the same Ubuntu kernel as our VirtualBox VM,
# booted with QEMU/KVM inside a container, so a bug can never hurt the real PC.
FROM ubuntu:26.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      linux-image-7.0.0-43-generic linux-modules-7.0.0-43-generic \
      qemu-system-x86 virtme-ng virtiofsd busybox-static kmod udev iproute2 procps \
      clang llvm gcc libc6-dev make libbpf-dev libelf-dev zlib1g-dev bpftool \
      stress-ng rt-tests git ca-certificates python3 util-linux \
 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends zstd && rm -rf /var/lib/apt/lists/*
COPY extract_btf.py /opt/
RUN python3 /opt/extract_btf.py /boot/vmlinuz-7.0.0-43-generic /opt/vmlinux.btf && rm /tmp/vmlinux
WORKDIR /proj
