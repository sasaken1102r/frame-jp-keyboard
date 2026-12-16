#!/bin/sh
# Build the voice-input runtime (the `speech` executable of speech.cpp) for the Steam Frame and pack
# it as frame-jp-keyboard-voice-runtime-<rt>-aarch64.tar.gz. Run it ON the Frame (aarch64 SteamOS)
# as the normal user; it needs git, podman (rootless, no sudo), tar and sha256sum:
#   scripts/build-voice-runtime.sh [WORK_DIR]
# The source is fetched on the Frame, and compiled inside a Debian bookworm container (glibc 2.36),
# so the binary also starts on SteamOS channels with an older glibc than the Frame's own (the stable
# SteamOS 0.4.5 has glibc 2.39; a build against the Frame's glibc asked for GLIBC_2.43). The build
# fails if the binary asks for a glibc newer than MAX_GLIBC or links libstdc++ dynamically.
# WORK_DIR (default ./voice-runtime-build) holds the checkout, the build and the archive; about
# 200 MB while building, plus the container image (~120 MB) and its apt packages on each run.
# The archive's SHA-256 is printed at the end: put it into injector/frame_jp_voice.py
# (RUNTIME_SHA256, RUNTIME_SIZE) and upload the archive to the release tagged voice-runtime-<rt>
# (see docs/voice-input-design_*.md, section 5).
#
# Environment:
#   SPEECHCPP_REPO   where to clone speech.cpp from (default: GitHub)
#   RUNTIME_REV      the <rt> in the archive name (default: 1)
#   JOBS             parallel compile jobs (default: nproc)
#   IMAGE            the build container (default: docker.io/library/debian:bookworm)
#   ARM_ARCH         -march for ggml (default: armv8.6-a+dotprod+i8mm+bf16+fp16)
#   OPENMP           ON (default) or OFF: ggml's threads through OpenMP (needs libgomp.so.1, which
#                    SteamOS has in gcc-libs) or ggml's own thread pool (libc and libm only)
#   MAX_GLIBC        the newest GLIBC_ symbol version allowed (default: 2.36)
set -eu

repo=${SPEECHCPP_REPO:-https://github.com/nyosegawa/speech.cpp.git}
# speech.cpp 0.18.2; its ggml submodule is pinned by this commit.
commit=cada7450294d428390737296067faa742cb79d5f
rev=${RUNTIME_REV:-1}
jobs=${JOBS:-$(nproc 2>/dev/null || echo 4)}
image=${IMAGE:-docker.io/library/debian:bookworm}
# gcc 12 (bookworm) does not know armv9.2-a. armv8.6-a with these extensions turns on ggml's DOTPROD,
# MATMUL_INT8 (i8mm), FP16 vector arithmetic and FMA code (checked with gcc -dM; ggml-cpu does not
# test the BF16 macro), but not SVE. On the Frame (128-bit SVE) it ran as fast as the Frame-native
# armv9.2-a build, which had SVE/SVE2 on, and about 2% faster than armv9-a+... (SVE/SVE2 on): 32 s
# of audio in 5.64 s vs 5.68 s (native) vs 5.77 s, 7 runs each, 2026-12-16.
arm_arch=${ARM_ARCH:-armv8.6-a+dotprod+i8mm+bf16+fp16}
openmp=${OPENMP:-ON}
max_glibc=${MAX_GLIBC:-2.36}
work=${1:-./voice-runtime-build}
name="frame-jp-keyboard-voice-runtime-$rev-aarch64"

if [ "$(uname -m)" != "aarch64" ]; then
    echo "This builds the Frame's runtime: run it on the Frame (aarch64), not $(uname -m)." >&2
    exit 1
fi
for tool in git podman tar sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || { echo "Missing tool: $tool" >&2; exit 1; }
done

mkdir -p "$work"
work=$(cd "$work" && pwd)
src="$work/speech.cpp"
stage="$work/$name"

# Fetch exactly the pinned commit (shallow), then its submodules.
if [ ! -d "$src/.git" ]; then
    git init -q "$src"
    git -C "$src" remote add origin "$repo"
fi
if [ "$(git -C "$src" rev-parse HEAD 2>/dev/null || true)" != "$commit" ]; then
    git -C "$src" fetch -q --depth 1 origin "$commit"
    git -C "$src" checkout -q --detach FETCH_HEAD
fi
git -C "$src" submodule update -q --init --recursive --depth 1 \
    || git -C "$src" submodule update -q --init --recursive
echo "speech.cpp $(cat "$src/VERSION" 2>/dev/null || echo '?') at $(git -C "$src" rev-parse HEAD)"

rm -rf "$stage"
mkdir -p "$stage"

# Inside the container (rootless podman: its root is this user, so the files stay ours):
# GGML_NATIVE=OFF with the architecture spelled out, because -mcpu=native on the Frame's mixed
# big/little cores leaves dotprod/i8mm off and runs at about half the speed. OpenMP stays on: without
# it (ggml's own thread pool) recognition measured about 20% slower on the Frame (RTFx 5.1 vs 6.2).
# speech.cpp links libstdc++ statically, so the binary needs only libc, libm and libgomp.
podman run --rm -v "$work:/work" \
    -e ARM_ARCH="$arm_arch" -e OPENMP="$openmp" -e JOBS="$jobs" -e MAX_GLIBC="$max_glibc" \
    -e STAGE="/work/$name" \
    "$image" sh -euc '
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -qq
        apt-get install -y -qq --no-install-recommends git cmake make g++ binutils ca-certificates >/dev/null
        echo "compiler: $(g++ --version | head -n 1), $(ldd --version | head -n 1)"
        git config --global --add safe.directory "*"
        cmake -S /work/speech.cpp -B /work/build \
            -DCMAKE_BUILD_TYPE=Release \
            -DBUILD_SHARED_LIBS=OFF \
            -DGGML_NATIVE=OFF \
            -DGGML_CPU_ARM_ARCH="$ARM_ARCH" \
            -DGGML_OPENMP="$OPENMP" \
            -DGGML_CCACHE=OFF >/work/cmake.log
        grep -E "ARM|march|OpenMP" /work/cmake.log || true
        cmake --build /work/build --target speech-cli -j "$JOBS"
        strip -o "$STAGE/speech" /work/build/speech
        echo
        echo "Dependencies of speech (in the container):"
        ldd "$STAGE/speech"
        if ldd "$STAGE/speech" | grep -q "libstdc++"; then
            echo "speech links libstdc++ dynamically; SteamOS channels may not have a new enough one." >&2
            exit 1
        fi
        newest=$(objdump -T "$STAGE/speech" | grep -o "GLIBC_[0-9][0-9.]*" | sed "s/GLIBC_//" | sort -uV | tail -n 1)
        echo "newest GLIBC symbol version: $newest (allowed: $MAX_GLIBC)"
        if [ "$(printf "%s\n%s\n" "$newest" "$MAX_GLIBC" | sort -V | tail -n 1)" != "$MAX_GLIBC" ]; then
            echo "speech needs glibc $newest, newer than $MAX_GLIBC." >&2
            exit 1
        fi
        echo "newest GOMP symbol version: $(objdump -T "$STAGE/speech" | grep -o "GOMP_[0-9][0-9.]*" | sort -uV | tail -n 1)"
    '

chmod 755 "$stage/speech"
cp "$src/LICENSE" "$stage/LICENSE.speech.cpp"
cp "$src/ggml/LICENSE" "$stage/LICENSE.ggml"
chmod 644 "$stage/LICENSE.speech.cpp" "$stage/LICENSE.ggml"

archive="$work/$name.tar.gz"
# Flat archive (speech and the licenses at the top level), no builder user names, stable times.
tar --owner=0 --group=0 --numeric-owner --mtime='2026-01-01 00:00:00' \
    -czf "$archive" -C "$stage" speech LICENSE.speech.cpp LICENSE.ggml

echo
ls -l "$stage/speech" "$archive"
echo
sha256sum "$archive"
echo
echo "Upload $(basename "$archive") to the release tagged voice-runtime-$rev and set RUNTIME_SHA256 and"
echo "RUNTIME_SIZE in injector/frame_jp_voice.py to the hash and size above."
