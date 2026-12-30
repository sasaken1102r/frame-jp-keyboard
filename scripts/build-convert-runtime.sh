#!/bin/sh
# Build the kana-kanji conversion runtime for the Steam Frame and pack it as
# frame-jp-keyboard-convert-runtime-<rt>-aarch64.tar.gz: fjk-convert (Mozc), fjk-rank (llama.cpp), the
# zenz model and the licenses. Run it on x86_64 Linux (WSL is fine; no root needed) with git, curl,
# tar, python3, gcc/g++ and make:
#   scripts/build-convert-runtime.sh [WORK_DIR]
# WORK_DIR (default ~/fjk-convert-build; keep it on a Linux file system) holds the pinned sources,
# the tools and the builds, about 3 GB. Both programs are cross-compiled with Zig for glibc 2.28, so
# they also start on SteamOS channels with an older glibc than the Frame's own.
# The archive's SHA-256 is printed at the end: put it into injector/fetch-convert.sh (sha256) and upload the
# archive to the release tagged convert-runtime-<rt>.
#
# Environment: RUNTIME_REV (default 1), JOBS (default: half the cores).
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
rev=${RUNTIME_REV:-1}
jobs=${JOBS:-$(( ($(nproc) + 1) / 2 ))}
work=${1:-$HOME/fjk-convert-build}
name="frame-jp-keyboard-convert-runtime-$rev-aarch64"

mozc_commit=0136c35782536cb43d710575c311cd4185982738      # 3.35.6354
llama_commit=2bbde6cd123cb9e344cb7fe4f58746c7f28a204d     # b13810
model_file=zenz-v3.2-small-Q5_K_M.gguf
model_url=https://huggingface.co/Miwa-Keita/zenz-v3.2-small-gguf/resolve/ef3e66e3665fe6a19598e6578e9b88a994b647fd/ggml-model-Q5_K_M.gguf
model_sha256=29c223d4c23327b80fd13ebb5ab2555057a46317997d5da391584ffbef0db673
bazelisk_url=https://github.com/bazelbuild/bazelisk/releases/download/v1.31.0/bazelisk-linux-amd64
bazelisk_sha256=37c6c243a5a0d2cb6a16a74012c108c47ae9eb5c0455251881e66e7f393a4ce1
cmake_url=https://github.com/Kitware/CMake/releases/download/v3.31.6/cmake-3.31.6-linux-x86_64.tar.gz
cmake_sha256=5a1133ff103c71eb5120e2cc3de922733e7d8a26a98ae716397e8676adb367bf
max_glibc=2.36

if [ "$(uname -sm)" != "Linux x86_64" ]; then
    echo "This cross-compiles on x86_64 Linux, not on $(uname -sm)." >&2
    exit 1
fi
mkdir -p "$work/tools"
work=$(cd "$work" && pwd)

# Fetch exactly one commit of a repository.
checkout() { # url commit directory
    [ -d "$3/.git" ] || { git init -q "$3" && git -C "$3" remote add origin "$1"; }
    if [ "$(git -C "$3" rev-parse HEAD 2>/dev/null || true)" != "$2" ]; then
        git -C "$3" fetch -q --depth 1 origin "$2"
        git -C "$3" checkout -q --detach FETCH_HEAD
    fi
}
checkout https://github.com/google/mozc.git "$mozc_commit" "$work/mozc"
checkout https://github.com/ggml-org/llama.cpp.git "$llama_commit" "$work/llama.cpp"
# Have a file with this SHA-256: checked on every run, downloaded again when it is missing or differs.
fetch() { # url sha256 file
    if ! echo "$2  $3" | sha256sum -c --status 2>/dev/null; then
        rm -f "$3" "$3.part"
        curl -fsSL -o "$3.part" "$1"
        echo "$2  $3.part" | sha256sum -c --quiet
        mv "$3.part" "$3"
    fi
}
fetch "$bazelisk_url" "$bazelisk_sha256" "$work/tools/bazelisk"
chmod +x "$work/tools/bazelisk"
fetch "$cmake_url" "$cmake_sha256" "$work/tools/cmake.tar.gz"
rm -rf "$work/tools/cmake" # always unpacked from the checked archive
mkdir -p "$work/tools/cmake"
tar -xzf "$work/tools/cmake.tar.gz" --strip-components=1 -C "$work/tools/cmake"
fetch "$model_url" "$model_sha256" "$work/$model_file"

# --- fjk-convert: built inside the Mozc tree, with Zig as the cross toolchain -----------------
mkdir -p "$work/mozc/src/fjk" "$HOME/.cache/zig"
cp "$here/converter/fjk_convert.cc" "$here/converter/BUILD.bazel" "$work/mozc/src/fjk/"
if ! grep -q hermetic_cc_toolchain "$work/mozc/src/MODULE.bazel"; then
    cat >>"$work/mozc/src/MODULE.bazel" <<'EOF'

bazel_dep(name = "hermetic_cc_toolchain", version = "4.3.0")

zig_toolchains = use_extension("@hermetic_cc_toolchain//toolchain:ext.bzl", "toolchains")
use_repo(zig_toolchains, "zig_sdk")
EOF
fi
cd "$work/mozc/src"
# Abseil compiles its AES code with -march=armv8-a+crypto, which Zig spells -mcpu=generic+crypto.
"$work/tools/bazelisk" build //fjk:fjk-convert \
    --config=oss_linux --config=release_build --nocheck_visibility --jobs="$jobs" --color=no --curses=no \
    --linkopt=-s "--per_file_copt=.*randen.*@-mcpu=generic+crypto" \
    --platforms=@zig_sdk//platform:linux_arm64 --extra_toolchains=@zig_sdk//toolchain:linux_arm64_gnu.2.28 \
    --sandbox_add_mount_pair="$HOME/.cache/zig" >"$work/mozc.log" 2>&1 \
    || { grep -E "error:|ERROR" "$work/mozc.log" | head -n 20 >&2; exit 1; }
external=$("$work/tools/bazelisk" info output_base 2>/dev/null)/external

# --- fjk-rank: CMake with the same Zig ----------------------------------------------------------
zig=""
for directory in "$external"/*zig*; do
    if [ -x "$directory/zig" ]; then zig="$directory/zig"; break; fi
done
[ -n "$zig" ] || { echo "Zig not found in $external" >&2; exit 1; }
mkdir -p "$work/tools/zig"
# The Frame's cores have dotprod and i8mm, which ggml uses for the quantized model.
target="-target aarch64-linux-gnu.2.28 -mcpu=generic+v8_6a+dotprod+i8mm+fullfp16+fp16fml"
printf '#!/bin/sh\nexec "%s" cc %s "$@"\n' "$zig" "$target" >"$work/tools/zig/cc"
printf '#!/bin/sh\nexec "%s" c++ %s "$@"\n' "$zig" "$target" >"$work/tools/zig/c++"
printf '#!/bin/sh\nexec "%s" ar "$@"\n' "$zig" >"$work/tools/zig/ar"
printf '#!/bin/sh\nexec "%s" ranlib "$@"\n' "$zig" >"$work/tools/zig/ranlib"
chmod +x "$work/tools/zig/"*
cmake="$work/tools/cmake/bin/cmake"
"$cmake" -S "$here/converter" -B "$work/rank" -DLLAMA_CPP_DIR="$work/llama.cpp" \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_OPENMP=OFF -DGGML_NATIVE=OFF -DCMAKE_EXE_LINKER_FLAGS=-s \
    -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 \
    -DCMAKE_C_COMPILER="$work/tools/zig/cc" -DCMAKE_CXX_COMPILER="$work/tools/zig/c++" \
    -DCMAKE_AR="$work/tools/zig/ar" -DCMAKE_RANLIB="$work/tools/zig/ranlib" >"$work/rank.log" 2>&1 \
    && "$cmake" --build "$work/rank" --target fjk-rank -j "$jobs" >>"$work/rank.log" 2>&1 \
    || { grep -iE "error" "$work/rank.log" | head -n 20 >&2; exit 1; }

# --- Pack -----------------------------------------------------------------------------------------
stage="$work/$name"
rm -rf "$stage"
mkdir -p "$stage"
cp "$work/mozc/src/bazel-bin/fjk/fjk-convert" "$work/rank/fjk-rank" "$stage/"
chmod 755 "$stage/fjk-convert" "$stage/fjk-rank"
for program in fjk-convert fjk-rank; do
    python3 "$here/scripts/check-elf.py" "$stage/$program" "$max_glibc"
done
cp "$work/$model_file" "$stage/"
cp "$work/mozc/LICENSE" "$stage/LICENSE.mozc"
cp "$work/mozc/src/data/installer/credits_en.html" "$stage/CREDITS.mozc.html"
cp "$work/mozc/src/data/dictionary_oss/README.txt" "$stage/LICENSE.mozc-dictionary"
cp "$work/llama.cpp/LICENSE" "$stage/LICENSE.llama.cpp"
cat >"$stage/NOTICE.zenz" <<EOF
$model_file is zenz-v3.2-small by Keita Miwa (Miwa-Keita on Hugging Face), unmodified.
Source:  $model_url
License: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)
         https://creativecommons.org/licenses/by-sa/4.0/legalcode
EOF
printf '%s\n' "$rev" >"$stage/VERSION"
find "$stage" -type f ! -name 'fjk-*' -exec chmod 644 {} +

archive="$work/$name.tar.gz"
# Flat archive, no builder user names, stable order and times.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='2026-01-01 00:00:00' -C "$stage" -cf - . | gzip -n >"$archive"
ls -l "$archive"
sha256sum "$archive"
