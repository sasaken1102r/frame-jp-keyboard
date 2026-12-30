#!/bin/sh
# Install or update frame-jp-keyboard as a user service on a Steam Frame. Run it on the headset as
# the normal user (no sudo needed):
#   ./install.sh                        install or update, then (re)start
#   ./install.sh --uninstall            stop and remove everything, voice input files included
#                                       (restart Steam afterwards to fully unload)
#   ./install.sh --remove-voice-model   remove only the voice input files (about 330 MB); the
#                                       keyboard stays, and the microphone offers the download again
#
# Files are taken from this directory: either the repository layout (dist/bundle.js,
# injector/*.py, contrib/frame-jp-keyboard.service,
# vendor/frame-updater/...) or all of them side by side (the release archive).
#
# Kana-kanji conversion (Mozc and a small language model, about 89 MB) is an archive of its own, so that
# updates stay small: fetch-convert.sh downloads it when $share_dir/convert does not have it yet (an
# archive lying next to this script is used instead). Without it the keyboard converts with the system's
# libanthy, and the service tries the download again by itself.
#
# Installing or updating never touches $share_dir/voice: the voice input files (the speech runtime and
# its models) are downloaded from the keyboard by those who use it, and stay across updates.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
config_home=${XDG_CONFIG_HOME:-$HOME/.config}
share_dir="$HOME/.local/share/frame-jp-keyboard" # the unit refers to this path via %h
voice_dir="$share_dir/voice" # see injector/frame_jp_voice.py (DEFAULT_VOICE_DIR)
unit_dir="$config_home/systemd/user"
unit="frame-jp-keyboard.service"
app_config_dir="$config_home/frame-jp-keyboard"

# Print the first existing file among the arguments.
find_file() {
    for candidate in "$@"; do
        if [ -f "$candidate" ]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    echo "Missing file: $1" >&2
    return 1
}

if [ "${1:-}" = "--uninstall" ]; then
    systemctl --user disable --now "$unit" 2>/dev/null || true
    rm -f "$unit_dir/$unit"
    rm -rf "$share_dir"
    systemctl --user daemon-reload
    cat <<EOF
Removed frame-jp-keyboard.
The keyboard code is still loaded in the running Steam client. Restart Steam (or reboot) to fully
unload it and get the stock keyboard back.
EOF
    exit 0
fi

if [ "${1:-}" = "--remove-voice-model" ]; then
    if [ -d "$voice_dir" ]; then
        rm -rf "$voice_dir"
        echo "Removed the voice input files ($voice_dir). The keyboard stays installed."
    else
        echo "No voice input files to remove ($voice_dir does not exist)."
    fi
    exit 0
fi

bundle=$(find_file "$here/dist/bundle.js" "$here/bundle.js")
injector=$(find_file "$here/injector/frame_jp_keyboard_injector.py" "$here/frame_jp_keyboard_injector.py")
voice_python=$(find_file "$here/injector/frame_jp_voice.py" "$here/frame_jp_voice.py")
mozc_python=$(find_file "$here/injector/frame_jp_mozc.py" "$here/frame_jp_mozc.py")
fetch_convert=$(find_file "$here/injector/fetch-convert.sh" "$here/fetch-convert.sh")
service=$(find_file "$here/contrib/$unit" "$here/$unit")
update_script=$(find_file "$here/vendor/frame-updater/frame-update.sh" "$here/frame-update.sh")
update_python=$(find_file "$here/vendor/frame-updater/python/frame_update.py" "$here/frame_update.py")
# Optional: only written by `npm run build`/`package` (scripts/build.js), so a plain repository
# checkout that never built still installs; the injector then reports its version as "dev".
version_file=""
for candidate in "$here/dist/VERSION" "$here/VERSION"; do
    if [ -f "$candidate" ]; then
        version_file=$candidate
        break
    fi
done

if ! python3 -c 'import aiohttp' 2>/dev/null; then
    echo "python3 with aiohttp is required but 'import aiohttp' failed." >&2
    exit 1
fi

mkdir -p "$share_dir" "$unit_dir" "$app_config_dir"
if ! sh "$fetch_convert" "$share_dir" "$here"; then
    echo "warning: the conversion files could not be installed. The keyboard converts with the system's" >&2
    echo "libanthy (much less accurate) until it gets them; it tries again by itself while it runs." >&2
    if ! python3 -c 'import ctypes; ctypes.CDLL("libanthy.so.0")' 2>/dev/null; then
        echo "warning: libanthy.so.0 not found either: it types hiragana without conversion." >&2
    fi
fi
cp "$bundle" "$share_dir/bundle.js"
cp "$injector" "$share_dir/frame_jp_keyboard_injector.py"
cp "$voice_python" "$share_dir/frame_jp_voice.py"
cp "$mozc_python" "$share_dir/frame_jp_mozc.py"
cp "$fetch_convert" "$share_dir/fetch-convert.sh"
cp "$update_script" "$share_dir/frame-update.sh"
cp "$update_python" "$share_dir/frame_update.py"
chmod 644 "$share_dir/bundle.js" "$share_dir/frame_update.py" "$share_dir/frame_jp_voice.py" "$share_dir/frame_jp_mozc.py"
chmod 755 "$share_dir/frame_jp_keyboard_injector.py" "$share_dir/frame-update.sh" "$share_dir/fetch-convert.sh"
if [ -n "$version_file" ]; then
    cp "$version_file" "$share_dir/VERSION"
    chmod 644 "$share_dir/VERSION"
fi
cp "$service" "$unit_dir/$unit"
chmod 644 "$unit_dir/$unit"

# frame-update.sh re-runs this install.sh with these options when the user installs an update from
# the keyboard's indicator (see frame-updater/README.md); frame-jp-keyboard currently takes none.
cat >"$app_config_dir/install-args" <<'EOF'
# Options frame-update.sh's `install` passes to this install.sh (one per line, # is a comment).
# Written by install.sh itself; frame-jp-keyboard currently has no options to record.
EOF

systemctl --user daemon-reload
systemctl --user enable "$unit"
systemctl --user restart "$unit"
sleep 2
systemctl --user --no-pager status "$unit" | head -n 5 || true

# The service only injects when no instance is loaded, so replace a running (older) one now.
if python3 "$share_dir/frame_jp_keyboard_injector.py" --once --bundle "$share_dir/bundle.js"; then
    :
else
    echo "(Steam's CDP is not reachable right now; the service injects once Steam is running.)"
fi

cat <<EOF

frame-jp-keyboard is installed and injects itself whenever Steam runs.
  Logs:       journalctl --user -u frame-jp-keyboard -f
  Re-inject:  python3 $share_dir/frame_jp_keyboard_injector.py --once
  Update:     tap the small dot on the keyboard. To stop the automatic (startup/hourly) check, run
              __fjk.settings.updateCheck = false; __fjk.setEnabled(true) in the CDP console
  Voice input: tap the microphone on the keyboard to download it (about 330 MB, only when used).
              Remove just those files: $0 --remove-voice-model
  Uninstall:  $0 --uninstall (removes the voice input files too)
EOF
