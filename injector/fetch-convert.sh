#!/bin/sh
# Get the kana-kanji conversion files (Mozc and a small language model, about 89 MB) into SHARE_DIR/convert,
# unless this version of them is there already:
#   fetch-convert.sh SHARE_DIR [ARCHIVE_DIR]
# They are an archive of their own in this repository's releases, so that updates stay small, and are used
# only if the SHA-256 matches. An archive lying in ARCHIVE_DIR is used instead of the download.
#
# Run by install.sh, and again by the service while the files are missing (injector/frame_jp_mozc.py).
# Prints "installed" when it put new files in place. On failure it exits with 1 and leaves what was there.
set -eu

share_dir=$1
archive_dir=${2:-}
rev=1
sha256=4ff270df1e24572a0c620d6936e3c4b7637a477e6d18ac269db3a76d83cd5d34 # printed by scripts/build-convert-runtime.sh
asset="frame-jp-keyboard-convert-runtime-$rev-aarch64.tar.gz"
url="https://github.com/sasaken1102r/frame-jp-keyboard/releases/download/convert-runtime-$rev/$asset"
convert_dir="$share_dir/convert" # see injector/frame_jp_mozc.py (RUNTIME)
part_dir="$share_dir/convert.part"

is_current() {
    [ "$(cat "$convert_dir/VERSION" 2>/dev/null)" = "$rev" ]
}

if is_current; then
    exit 0
fi
mkdir -p "$share_dir"
# One at a time: install.sh waits for a download the service has started, and then finds it done.
if command -v flock >/dev/null 2>&1; then
    exec 9>"$share_dir/convert.lock"
    flock -w 1000 9
    if is_current; then
        exit 0
    fi
fi
trap 'rm -rf "$part_dir"' EXIT
trap 'exit 1' HUP INT TERM
rm -rf "$part_dir"
mkdir -p "$part_dir/files"
archive="$archive_dir/$asset"
if [ -z "$archive_dir" ] || [ ! -f "$archive" ]; then
    archive="$part_dir/$asset"
    echo "Downloading the conversion files (about 89 MB, only once)..."
    curl --silent --show-error --fail --location --proto =https --proto-redir =https \
        --connect-timeout 15 --max-time 900 -o "$archive" "$url"
fi
if [ "$(sha256sum "$archive" | cut -d ' ' -f 1)" != "$sha256" ]; then
    echo "$asset does not have the expected SHA-256." >&2
    exit 1
fi
tar -xzf "$archive" -C "$part_dir/files" --no-same-owner
rm -rf "$convert_dir"
mv "$part_dir/files" "$convert_dir"
echo installed
