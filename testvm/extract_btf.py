"""Pull the kernel type information (BTF) out of a compressed vmlinuz file.

On a real machine it is simply /sys/kernel/btf/vmlinux. In the container a
different kernel is running, so it has to come from the file.
"""
import subprocess, sys

src, dst = sys.argv[1], sys.argv[2]
data = open(src, "rb").read()
start = data.find(b"\x28\xb5\x2f\xfd")          # start marker of zstd data
if start < 0:
    sys.exit("no zstd-compressed kernel found in " + src)
elf = subprocess.run(["zstd", "-dcq"], input=data[start:], capture_output=True).stdout
if not elf.startswith(b"\x7fELF"):
    sys.exit("could not unpack " + src)
open("/tmp/vmlinux", "wb").write(elf)
subprocess.run(["llvm-objcopy", "--dump-section", ".BTF=" + dst, "/tmp/vmlinux", "/dev/null"], check=True)
