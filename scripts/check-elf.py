#!/usr/bin/env python3
"""Check a built program: aarch64, links only the C library, and asks for no glibc newer than given.

Usage: check-elf.py PROGRAM MAX_GLIBC   (used by scripts/build-convert-runtime.sh; needs no binutils)
"""
import re
import sys
from pathlib import Path

ALLOWED = {"libc.so.6", "libm.so.6", "libpthread.so.0", "libdl.so.2", "librt.so.1", "ld-linux-aarch64.so.1"}


def main() -> int:
    data = Path(sys.argv[1]).read_bytes()
    newest_allowed = tuple(int(n) for n in sys.argv[2].split("."))
    if data[:4] != b"\x7fELF" or int.from_bytes(data[18:20], "little") != 183:
        print(f"{sys.argv[1]} is not an aarch64 program", file=sys.stderr)
        return 1
    versions = {tuple(int(n) for n in m.split(b".")) for m in re.findall(rb"\0GLIBC_(\d+\.\d+(?:\.\d+)?)(?=\0)", data)}
    libraries = {m.decode() for m in re.findall(rb"\0((?:lib|ld-)[\w.+-]*\.so(?:\.\d+)*)(?=\0)", data)}
    print(f"{Path(sys.argv[1]).name}: glibc {'.'.join(map(str, max(versions, default=(0,))))}, {', '.join(sorted(libraries))}")
    if max(versions, default=(0,)) > newest_allowed or not libraries <= ALLOWED:
        print("needs a newer glibc or another library than SteamOS is sure to have", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
