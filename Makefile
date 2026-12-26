# Builds everything into build/. Usage: make | make test | make bench | make clean
CLANG   ?= clang
CC      ?= gcc
BPFTOOL ?= bpftool
BUILD   ?= build
BTF     ?= /sys/kernel/btf/vmlinux

CFLAGS     := -g -O2 -Wall -Wextra -Wno-unused-parameter -Wno-sign-compare
BPF_CFLAGS := -g -O2 -Wall -target bpf -mcpu=v3 -D__TARGET_ARCH_x86 \
              -Wno-compare-distinct-pointer-types -Wno-missing-declarations
INCLUDES   := -I$(BUILD) -Iinclude -Isrc

all: $(BUILD)/sched_ctl $(BUILD)/latmon

$(BUILD):
	mkdir -p $@

# 1. Descriptions of the running kernel's internal data types.
$(BUILD)/vmlinux.h: | $(BUILD)
	$(BPFTOOL) btf dump file $(BTF) format c > $@.tmp && mv $@.tmp $@

# 2. Compile the scheduler to eBPF bytecode.
$(BUILD)/sched_adaptive.bpf.o: src/sched_adaptive.bpf.c src/sched_adaptive.h $(BUILD)/vmlinux.h
	$(CLANG) $(BPF_CFLAGS) $(INCLUDES) -c $< -o $@

# 3. Wrap the bytecode in a C header so sched_ctl can carry it inside itself.
$(BUILD)/sched_adaptive.bpf.skel.h: $(BUILD)/sched_adaptive.bpf.o
	$(BPFTOOL) gen skeleton $< name sched_adaptive > $@.tmp && mv $@.tmp $@

# 4. The normal programs.
$(BUILD)/sched_ctl: src/sched_ctl.c src/sched_adaptive.h $(BUILD)/sched_adaptive.bpf.skel.h
	$(CC) $(CFLAGS) $(INCLUDES) $< -o $@ -lbpf -lelf -lz

$(BUILD)/latmon: bench/latmon.c | $(BUILD)
	$(CC) $(CFLAGS) $< -o $@ -lpthread

# Optional: the standard scheduler benchmark, by Chris Mason (needs internet).
$(BUILD)/schbench: | $(BUILD)
	rm -rf $(BUILD)/schbench-src
	git clone -q --depth 1 https://github.com/masoncl/schbench.git $(BUILD)/schbench-src
	$(MAKE) -C $(BUILD)/schbench-src
	cp $(BUILD)/schbench-src/schbench $@

schbench: $(BUILD)/schbench

# Safety checks and measurements; both need root.
test: all
	sudo bash tests/run_tests.sh

bench: all
	sudo bash scripts/run_bench.sh

clean:
	rm -rf $(BUILD)

.PHONY: all schbench test bench clean
.DELETE_ON_ERROR:
