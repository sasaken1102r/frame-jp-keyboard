"""Voice input for frame-jp-keyboard: model downloads and on-device recognition, for the injector.

Imported (optionally) by frame_jp_keyboard_injector.py and installed next to it by install.sh. Standard
library + aiohttp only. See docs/voice-input-design_*.md for the design.

The page talks to it through a CDP binding, fjkVoice(JSON) with {"action": ...}:
  status | download | cancelDownload | start {"language": "auto"|"ja"|"en", "session": int} | stop | cancel
and gets messages through window.__fjk.voice.receive(message), each with a "type":
  status    {installed, partialBytes, totalBytes, freeBytes, downloading}
  progress  {doneBytes, totalBytes}           (at most 4 per second)
  installed                                   (the download finished)
  listening                                   (audio is flowing)
  level     {rms}                             (0..1, raw RMS of ~100 ms of audio, at most 10 per second)
  text      {text}                            (one finished utterance)
  done                                        (recognition finished, after stop or the 120 s limit)
  cancelled {during: "download"|"record"}
  error     {code: network|disk|checksum|mic|runtime|busy, during: "download"|"record"}
Messages of a recording (listening, level, text, done, cancelled/error with during "record") carry the
`session` number the page gave with its start, when it gave one. totalBytes counts only the files still
missing (so it is what the download will fetch), and progress counts toward the same total.

Files live in VOICE_DIR (~/.local/share/frame-jp-keyboard/voice, or $FJK_VOICE_DIR): the `speech`
executable of speech.cpp (from the voice-runtime release archive), the recognition model and the VAD
model. Each download goes to <name>.part, resumes with a Range request, and is renamed into place only
after its SHA-256 matches. For development, $FJK_VOICE_RUNTIME_URL / $FJK_VOICE_RUNTIME_SHA256
replace the runtime archive's source, and an executable `speech` already in VOICE_DIR counts as an
installed runtime whatever its origin (so a locally built one can be dropped in by hand).

Recording: pw-record (or $FJK_VOICE_CAPTURE_CMD, for tests) writes 16 kHz mono s16 PCM to a pipe; we
read it, measure its level, and write it to `speech asr ... -` on another pipe. speech prints one line
per utterance. Audio never touches the disk, and recognized text is never logged.
"""
from __future__ import annotations

import array
import asyncio
import hashlib
import json
import math
import os
import shlex
import shutil
import subprocess
import sys
import tarfile
import time
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import aiohttp

VOICE_BINDING_NAME = "fjkVoice"
RECEIVE_EXPRESSION = "window.__fjk && window.__fjk.voice && window.__fjk.voice.receive({message})"

DEFAULT_VOICE_DIR = Path.home() / ".local/share/frame-jp-keyboard/voice"

# --- What to download (versions pinned; see the design, section 2) -----------------------------
# The runtime archive (scripts/build-voice-runtime.sh) is a separate release asset, so keyboard
# updates don't rebuild it. RUNTIME_SHA256/RUNTIME_SIZE are those of the archive that script built
# on the Frame for voice-runtime-1; replace them if a different build is uploaded.
RUNTIME_TAG = "voice-runtime-1"
RUNTIME_ASSET = "frame-jp-keyboard-voice-runtime-1-aarch64.tar.gz"
RUNTIME_URL = f"https://github.com/sasaken1102r/frame-jp-keyboard/releases/download/{RUNTIME_TAG}/{RUNTIME_ASSET}"
RUNTIME_SHA256 = "9220f1d19639915804d0871c35baa7aa0c11d3b9b0a29eadbab8bee33507f927"
RUNTIME_SIZE = 3515311
RUNTIME_NAME = "speech"
# Members taken from the archive (anything else in it is ignored).
RUNTIME_MEMBERS = (RUNTIME_NAME, "LICENSE.speech.cpp", "LICENSE.ggml")

MODEL_NAME = "cohere-transcribe-456M-v2.0-Q5_K.gguf"
MODEL_URL = ("https://huggingface.co/sakasegawa/cohere-transcribe-2.0-nano-GGUF/resolve/"
             "4155e4a616703c5ca9c62e75b3fb73c12abaaecf/cohere-transcribe-456M-v2.0-Q5_K.gguf")
MODEL_SHA256 = "3d302912d2d61db4de9af715f36223272f968001694c5151c7d618ad4929614f"
MODEL_SIZE = 323258208

VAD_NAME = "silero-vad-309K-v6.2-F32.gguf"
VAD_URL = ("https://huggingface.co/sakasegawa/silero-vad-GGUF/resolve/"
           "7fcb7aa2a70c312f8579fc987b3e1cdecf9321ca/silero-vad-309K-v6.2-F32.gguf")
VAD_SHA256 = "2fc312514e5fc4fa4ffd02b25c76a4853fa4130e8fb9777d01502183b01238cb"
VAD_SIZE = 1238624

FREE_SPACE_MARGIN = 64 * 1024 * 1024
PROGRESS_INTERVAL_SECONDS = 0.25
DOWNLOAD_CHUNK_BYTES = 256 * 1024
DOWNLOAD_TIMEOUT = aiohttp.ClientTimeout(total=None, connect=20, sock_connect=20, sock_read=60)

# --- Recording (design, section 3) ------------------------------------------------------------
SAMPLE_RATE = 16000
BYTES_PER_SECOND = SAMPLE_RATE * 2
LEVEL_WINDOW_BYTES = BYTES_PER_SECOND // 10  # ~100 ms -> `level` at 10 Hz
CAPTURE_COMMAND = ["pw-record", "--raw", "--rate", str(SAMPLE_RATE), "--channels", "1", "--format", "s16", "-"]
LANGUAGES = ("auto", "ja", "en")
THREADS = 8
NICE = 10
MAX_RECORD_SECONDS = 120.0
FIRST_AUDIO_TIMEOUT_SECONDS = 3.0
FINISH_TIMEOUT_SECONDS = 30.0
# Exit codes of `speech asr` that still mean it wrote every text (3: an utterance hit the model's
# longest output; see `speech asr --help`).
SPEECH_OK_EXIT_CODES = (0, 3)


@dataclass(frozen=True)
class VoiceFile:
    """One file to download: `name` is what ends up in the voice folder."""
    name: str
    url: str
    sha256: str
    size: int
    archive: bool = False  # a tar.gz to unpack (the runtime), not the file itself

    @property
    def part_name(self) -> str:
        """The download's temporary name (the archive's own name for the runtime)."""
        return (RUNTIME_ASSET if self.archive else self.name) + ".part"


def voice_dir() -> Path:
    """Where the voice files live ($FJK_VOICE_DIR overrides it, for development)."""
    override = os.environ.get("FJK_VOICE_DIR", "")
    return Path(override).expanduser() if override else DEFAULT_VOICE_DIR


def voice_files() -> list[VoiceFile]:
    """The three files, smallest first (a failure shows up before the big download)."""
    runtime_url = os.environ.get("FJK_VOICE_RUNTIME_URL", "") or RUNTIME_URL
    runtime_sha = (os.environ.get("FJK_VOICE_RUNTIME_SHA256", "") or RUNTIME_SHA256).lower()
    return [
        VoiceFile(VAD_NAME, VAD_URL, VAD_SHA256, VAD_SIZE),
        VoiceFile(RUNTIME_NAME, runtime_url, runtime_sha, RUNTIME_SIZE, archive=True),
        VoiceFile(MODEL_NAME, MODEL_URL, MODEL_SHA256, MODEL_SIZE),
    ]


def is_installed(folder: Path, item: VoiceFile) -> bool:
    """A model counts when it has its full size (it got its name only after its hash matched); the
    runtime when `speech` is an executable file."""
    path = folder / item.name
    try:
        if item.archive:
            return path.is_file() and os.access(path, os.X_OK)
        return path.stat().st_size == item.size
    except OSError:
        return False


def part_size(folder: Path, item: VoiceFile) -> int:
    try:
        return (folder / item.part_name).stat().st_size
    except OSError:
        return 0


def free_bytes(folder: Path) -> int:
    """Free space where the folder is (or would be created)."""
    path = folder
    while not path.exists() and path != path.parent:
        path = path.parent
    try:
        return shutil.disk_usage(path).free
    except OSError:
        return 0


def describe(folder: Path) -> dict:
    """The `status` message, without its type: totalBytes/partialBytes cover only what is missing."""
    missing = [item for item in voice_files() if not is_installed(folder, item)]
    return {
        "installed": not missing,
        "partialBytes": sum(min(part_size(folder, item), item.size) for item in missing),
        "totalBytes": sum(item.size for item in missing),
        "freeBytes": free_bytes(folder),
    }


class VoiceError(Exception):
    """A failure the page is told about: code is one of the protocol's error codes."""

    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(detail or code)
        self.code = code


def _hash_file(path: Path) -> "hashlib._Hash":
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest


def _fsync_and_close(handle) -> None:
    handle.flush()
    os.fsync(handle.fileno())
    handle.close()


def _unpack_runtime(archive: Path, folder: Path) -> None:
    """Take RUNTIME_MEMBERS (regular files only, by exact top-level name) out of the verified archive."""
    with tarfile.open(archive, "r:gz") as tar:
        members = {m.name.removeprefix("./"): m for m in tar.getmembers() if m.isfile()}
        if RUNTIME_NAME not in members:
            raise VoiceError("checksum", "runtime archive has no speech")
        for name in RUNTIME_MEMBERS:
            member = members.get(name)
            if member is None:
                continue
            source = tar.extractfile(member)
            if source is None:
                continue
            temp = folder / f"{name}.tmp"
            with source, open(temp, "wb") as target:
                shutil.copyfileobj(source, target)
                target.flush()
                os.fsync(target.fileno())
            os.chmod(temp, 0o755 if name == RUNTIME_NAME else 0o644)
            os.replace(temp, folder / name)


class VoiceService:
    """Downloads and recordings for the page. Lives as long as the injector: a download keeps going
    across CDP reconnects (Steam restarts) and reports to whichever page is connected; a recording
    belongs to the session that started it and is killed when that session goes away."""

    def __init__(self, log: Callable[[str], None] = print, folder: Path | None = None,
                 capture_command: list[str] | None = None) -> None:
        self.log = log
        self.folder = folder or voice_dir()
        env_capture = os.environ.get("FJK_VOICE_CAPTURE_CMD", "")
        self.capture_command = capture_command or (shlex.split(env_capture) if env_capture else CAPTURE_COMMAND)
        self.session = None  # the connected CdpSession, if any
        self._download: asyncio.Task | None = None
        self._recording: Recording | None = None
        self._in_flight: dict[str, asyncio.Task] = {}
        self._order = asyncio.Lock()

    # --- Talking to the page --------------------------------------------------------------------
    def attach(self, session) -> None:
        """A page connected (call before the page's first fjkVoice call can arrive)."""
        self.session = session

    def detach(self, session) -> None:
        """That session closed: kill its recording (quietly; the page is gone), keep any download."""
        if self.session is session:
            self.session = None
        if self._recording is not None and self._recording.session is session and not self._recording.finished:
            self._recording.kill()
            self.log("voice: recording dropped (the page disconnected)")

    async def push(self, message: dict, session=None, ordered: bool = True) -> None:
        """Call window.__fjk.voice.receive(message) in the page. Ordered pushes go out one at a time in
        call order (text before done, ...). Failures log the kind only: the message may carry text."""
        target = session or self.session
        if target is None or target.closed:
            return
        expression = RECEIVE_EXPRESSION.format(message=json.dumps(message))
        try:
            if ordered:
                async with self._order:  # asyncio.Lock is FIFO, so pushes keep their call order
                    await target.evaluate(expression)
            else:
                await target.evaluate(expression)
        except Exception as error:  # CdpError, TimeoutError: the page may be reloading
            self.log(f"voice: push {message.get('type')} failed: {type(error).__name__}")

    def push_soon(self, message: dict, session=None, coalesce: str | None = None) -> None:
        """Push without waiting. With `coalesce`, the message is unordered and dropped while the
        previous one of that kind is still on its way (levels, progress: the next one supersedes it)."""
        if coalesce:
            previous = self._in_flight.get(coalesce)
            if previous is not None and not previous.done():
                return
        task = asyncio.ensure_future(self.push(message, session, ordered=coalesce is None))
        if coalesce:
            self._in_flight[coalesce] = task

    async def push_status(self, session=None) -> None:
        status = await asyncio.to_thread(describe, self.folder)
        status["downloading"] = self.downloading
        await self.push({"type": "status", **status}, session)

    @property
    def downloading(self) -> bool:
        return self._download is not None and not self._download.done()

    @property
    def recording(self) -> bool:
        return self._recording is not None and not self._recording.finished

    # --- Page requests ----------------------------------------------------------------------------
    async def handle(self, payload: str, session) -> None:
        """Serve one fjkVoice(JSON) call from the page."""
        try:
            message = json.loads(payload)
            action = message.get("action") if isinstance(message, dict) else None
        except ValueError:
            message, action = {}, None
        if action == "status":
            await self.push_status(session)
        elif action == "download":
            if self.downloading or self.recording:
                await self.push({"type": "error", "code": "busy", "during": "download"}, session)
                return
            self._download = asyncio.ensure_future(self._run_download())
        elif action == "cancelDownload":
            if self.downloading:
                self._download.cancel()
        elif action == "start":
            take = message.get("session")
            take = take if isinstance(take, int) and not isinstance(take, bool) else None
            if self.downloading or self.recording:
                busy = {"type": "error", "code": "busy", "during": "record"}
                await self.push({**busy, "session": take} if take is not None else busy, session)
                return
            language = message.get("language", "auto")
            self._recording = Recording(self, session, language if language in LANGUAGES else "auto", take)
            await self._recording.start()
        elif action == "stop":
            if self._recording is not None:
                self._recording.stop("stop")
        elif action == "cancel":
            if self._recording is not None:
                await self._recording.cancel()
        else:
            self.log("voice: bad request from the page")

    # --- Download ---------------------------------------------------------------------------------
    async def _run_download(self) -> None:
        started = time.monotonic()
        try:
            await self._download_all()
        except asyncio.CancelledError:
            self.log("voice: download cancelled (partial files kept)")
            await self.push({"type": "cancelled", "during": "download"})
            return
        except VoiceError as error:
            self.log(f"voice: download failed: {error.code} ({error})")
            await self.push({"type": "error", "code": error.code, "during": "download"})
            return
        except Exception as error:  # never let a surprise kill the service
            self.log(f"voice: download failed: {type(error).__name__}: {error}")
            await self.push({"type": "error", "code": "network", "during": "download"})
            return
        self.log(f"voice: download finished in {time.monotonic() - started:.0f} s")
        await self.push({"type": "installed"})

    async def _download_all(self) -> None:
        folder = self.folder
        try:
            folder.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise VoiceError("disk", f"cannot create {folder}: {error.strerror}") from error
        missing = [item for item in voice_files() if not is_installed(folder, item)]
        if not missing:
            return
        for item in missing:
            if not item.sha256:
                raise VoiceError("checksum", f"no SHA-256 configured for {item.name}")
        progress = {"done": sum(min(part_size(folder, i), i.size) for i in missing),
                    "total": sum(i.size for i in missing), "last": 0.0}
        needed = progress["total"] - progress["done"] + FREE_SPACE_MARGIN
        if free_bytes(folder) < needed:
            raise VoiceError("disk", f"need {needed} bytes free")
        self.log(f"voice: downloading {len(missing)} file(s), {progress['total']} bytes "
                 f"({progress['done']} already partly downloaded)")
        self._send_progress(progress, force=True)
        async with aiohttp.ClientSession(timeout=DOWNLOAD_TIMEOUT) as http:
            for item in missing:
                await self._download_one(http, item, progress)
        self._send_progress(progress, force=True)

    def _send_progress(self, progress: dict, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - progress["last"] < PROGRESS_INTERVAL_SECONDS:
            return
        progress["last"] = now
        message = {"type": "progress", "doneBytes": progress["done"], "totalBytes": progress["total"]}
        self.push_soon(message, coalesce=None if force else "progress")

    async def _download_one(self, http: aiohttp.ClientSession, item: VoiceFile, progress: dict) -> None:
        """Fetch one file into its .part (resuming), check its hash, move it into place."""
        folder = self.folder
        part = folder / item.part_name
        have = part_size(folder, item)
        if have > item.size:  # a stale or foreign .part: start over
            part.unlink(missing_ok=True)
            progress["done"] -= min(have, item.size)
            have = 0
        digest = await asyncio.to_thread(_hash_file, part) if have else hashlib.sha256()
        if have < item.size:
            headers = {"Range": f"bytes={have}-"} if have else {}
            try:
                async with http.get(item.url, headers=headers) as response:
                    if response.status == 416 and have:
                        pass  # nothing left to fetch: the .part is complete (the hash decides)
                    elif response.status not in (200, 206):
                        raise VoiceError("network", f"{item.name}: HTTP {response.status}")
                    else:
                        if response.status == 200 and have:  # the server ignored Range: start over
                            progress["done"] -= have
                            have = 0
                            digest = hashlib.sha256()
                        length = response.content_length
                        if length is not None and item.archive and have + length != item.size:
                            # An overridden runtime URL: trust the server's size for the progress bar.
                            progress["total"] += have + length - item.size
                        try:
                            handle = open(part, "ab" if have else "wb")
                        except OSError as error:
                            raise VoiceError("disk", f"{part}: {error.strerror}") from error
                        try:
                            async for chunk in response.content.iter_chunked(DOWNLOAD_CHUNK_BYTES):
                                handle.write(chunk)
                                digest.update(chunk)
                                progress["done"] += len(chunk)
                                self._send_progress(progress)
                        except OSError as error:
                            raise VoiceError("disk", f"{part}: {error.strerror}") from error
                        finally:
                            await asyncio.to_thread(_fsync_and_close, handle)
            except (aiohttp.ClientError, asyncio.TimeoutError) as error:
                raise VoiceError("network", f"{item.name}: {type(error).__name__}") from error
        if digest.hexdigest() != item.sha256:
            part.unlink(missing_ok=True)
            raise VoiceError("checksum", f"{item.name}: SHA-256 mismatch")
        try:
            if item.archive:
                await asyncio.to_thread(_unpack_runtime, part, folder)
                part.unlink(missing_ok=True)
            else:
                os.replace(part, folder / item.name)
        except OSError as error:
            raise VoiceError("disk", f"{item.name}: {error.strerror}") from error
        self.log(f"voice: {item.name} verified")


class Recording:
    """One take: capture -> (level) -> speech -> text lines, until stop, cancel or the time limit."""

    def __init__(self, service: VoiceService, session, language: str, take: int | None = None) -> None:
        self.service = service
        self.session = session
        self.language = language
        self.take = take  # the page's `session` number from start, echoed on every message of this take
        self.finished = False
        self._capture: asyncio.subprocess.Process | None = None
        self._speech: asyncio.subprocess.Process | None = None
        self._queue: asyncio.Queue = asyncio.Queue()
        self._tasks: list[asyncio.Task] = []
        self._first_audio = asyncio.Event()
        self._stopping = False
        self._killed = False
        self._audio_bytes = 0
        self._utterances = 0
        self._stop_time = 0.0

    def _tag(self, message: dict) -> dict:
        return {**message, "session": self.take} if self.take is not None else message

    def _push(self, message: dict, coalesce: str | None = None) -> None:
        if not self._killed:
            self.service.push_soon(self._tag(message), self.session, coalesce)

    async def start(self) -> None:
        folder = self.service.folder
        speech = folder / RUNTIME_NAME
        model, vad = folder / MODEL_NAME, folder / VAD_NAME
        if not (os.access(speech, os.X_OK) and model.is_file() and vad.is_file()):
            self._fail("runtime", "voice files are not installed")
            # Removed while the page thought them installed (install.sh --remove-voice-model): the
            # status after the error takes the page back to its download prompt.
            asyncio.ensure_future(self.service.push_status(self.session))
            return
        command = [str(speech), "asr", str(model), "--vad", str(vad), "--rate", str(SAMPLE_RATE),
                   "--language", self.language, "--device", "cpu", "--threads", str(THREADS), "-"]
        nice = shutil.which("nice")
        if nice:  # below VR in priority; done by exec so every thread speech starts inherits it
            command = [nice, "-n", str(NICE)] + command
        env = {**os.environ, "SPEECH_NO_UPDATE_CHECK": "1"}
        try:
            self._speech = await asyncio.create_subprocess_exec(
                *command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL, env=env)
        except OSError as error:
            self._fail("runtime", f"cannot start speech: {type(error).__name__}")
            return
        try:
            self._capture = await asyncio.create_subprocess_exec(
                *self.service.capture_command, stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        except OSError as error:
            self._fail("mic", f"cannot start {self.service.capture_command[0]}: {type(error).__name__}")
            return
        self._tasks = [asyncio.ensure_future(self._read_capture()),
                       asyncio.ensure_future(self._write_speech()),
                       asyncio.ensure_future(self._read_speech())]
        try:
            await asyncio.wait_for(self._first_audio.wait(), FIRST_AUDIO_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            if not self.finished:
                self._fail("mic", "no audio from the capture command")
            return
        if self.finished:
            return
        self.service.log(f"voice: recording ({self.language})")
        self._push({"type": "listening"})
        self._tasks.append(asyncio.ensure_future(self._limit()))

    async def _limit(self) -> None:
        await asyncio.sleep(MAX_RECORD_SECONDS)
        self.stop("limit")

    async def _read_capture(self) -> None:
        """Capture stdout -> queue, measuring the level every ~100 ms."""
        assert self._capture is not None and self._capture.stdout is not None
        window = bytearray()
        while True:
            chunk = await self._capture.stdout.read(LEVEL_WINDOW_BYTES)
            if not chunk:
                break
            self._first_audio.set()
            self._audio_bytes += len(chunk)
            self._queue.put_nowait(chunk)
            window += chunk
            while len(window) >= LEVEL_WINDOW_BYTES:
                samples = array.array("h", bytes(window[:LEVEL_WINDOW_BYTES]))
                del window[:LEVEL_WINDOW_BYTES]
                if sys.byteorder != "little":
                    samples.byteswap()
                rms = math.sqrt(sum(s * s for s in samples) / len(samples)) / 32768.0
                self._push({"type": "level", "rms": round(min(rms, 1.0), 4)}, coalesce="level")
        code = await self._capture.wait()
        self._queue.put_nowait(None)  # end of audio: the writer closes speech's stdin
        if not self._stopping and not self._killed:
            if code == 0:
                self.stop("capture ended")  # e.g. a test feeder that ran out: finish normally
            else:
                self._fail("mic", f"capture exited with {code}")

    async def _write_speech(self) -> None:
        """Queue -> speech stdin; EOF on the end marker. Decoupled from the reader, so a busy speech
        never stalls the capture pipe."""
        assert self._speech is not None and self._speech.stdin is not None
        stdin = self._speech.stdin
        try:
            while True:
                chunk = await self._queue.get()
                if chunk is None:
                    break
                stdin.write(chunk)
                await stdin.drain()
            stdin.close()
            await stdin.wait_closed()
        except (BrokenPipeError, ConnectionResetError):
            pass  # speech died; _read_speech reports it

    async def _read_speech(self) -> None:
        """speech stdout -> `text` per non-empty line; at its end, `done` or an error."""
        assert self._speech is not None and self._speech.stdout is not None
        async for raw in self._speech.stdout:
            # A terminal would get \r-redrawn partial text; a pipe gets final lines. Keep the last part.
            text = raw.decode("utf-8", errors="replace").rstrip("\r\n").split("\r")[-1].strip()
            if text:
                self._utterances += 1
                self._push({"type": "text", "text": text})
        code = await self._speech.wait()
        if self._killed or self.finished:
            return
        if not self._stopping or code not in SPEECH_OK_EXIT_CODES:
            self._fail("runtime", f"speech exited with {code}")
            return
        self._finish()
        seconds = self._audio_bytes / BYTES_PER_SECOND
        self.service.log(f"voice: {seconds:.1f} s of audio, {self._utterances} utterance(s), "
                         f"done {time.monotonic() - self._stop_time:.2f} s after stop")
        self._push({"type": "done"})

    def stop(self, reason: str) -> None:
        """End the audio (stop the capture; speech gets EOF and finishes the utterance it is on), then
        `done`. A FINISH_TIMEOUT_SECONDS watchdog kills speech if it never ends."""
        if self._stopping or self.finished:
            return
        self._stopping = True
        self._stop_time = time.monotonic()
        self.service.log(f"voice: stopping ({reason})")
        if self._capture is not None and self._capture.returncode is None:
            try:
                self._capture.terminate()
            except ProcessLookupError:
                pass
        self._tasks.append(asyncio.ensure_future(self._watchdog()))

    async def _watchdog(self) -> None:
        await asyncio.sleep(FINISH_TIMEOUT_SECONDS)
        if not self.finished:
            self._fail("runtime", "speech did not finish in time")

    async def cancel(self) -> None:
        if self.finished:
            return
        self.kill()
        self.service.log("voice: recording cancelled")
        await self.service.push(self._tag({"type": "cancelled", "during": "record"}), self.session)

    def kill(self) -> None:
        """Kill both processes and stop every task, sending nothing."""
        self._killed = True
        self._finish()

    def _fail(self, code: str, detail: str) -> None:
        if self.finished:
            return
        self.service.log(f"voice: recording failed: {code} ({detail})")
        self._finish()
        self.service.push_soon(self._tag({"type": "error", "code": code, "during": "record"}), self.session)

    def _finish(self) -> None:
        self.finished = True
        for process in (self._capture, self._speech):
            if process is not None and process.returncode is None:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
        current = asyncio.current_task()
        for task in self._tasks:
            if task is not current and not task.done():
                task.cancel()
        # Reap the killed processes so they don't linger as zombies.
        for process in (self._capture, self._speech):
            if process is not None and process.returncode is None:
                asyncio.ensure_future(process.wait())


def selftest(wav: Path, folder: Path | None = None) -> int:
    """Recognize a WAV file with the installed voice files and print the text, the time and the peak
    memory. A 16 kHz mono 16-bit WAV goes through stdin exactly like a recording (at full speed);
    any other WAV is passed to speech as a file."""
    import resource  # Unix only; imported here so the module itself still loads anywhere

    folder = folder or voice_dir()
    missing = [item.name for item in voice_files() if not is_installed(folder, item)]
    if missing:
        print(f"voice files missing in {folder}: {', '.join(missing)}")
        return 1
    try:
        with wave.open(str(wav), "rb") as reader:
            params = reader.getparams()
            frames = reader.readframes(params.nframes)
    except (OSError, wave.Error, EOFError) as error:
        print(f"cannot read {wav}: {error}")
        return 1
    duration = params.nframes / params.framerate
    piped = params.framerate == SAMPLE_RATE and params.nchannels == 1 and params.sampwidth == 2
    command = [str(folder / RUNTIME_NAME), "asr", str(folder / MODEL_NAME), "--vad", str(folder / VAD_NAME),
               "--rate", str(SAMPLE_RATE), "--language", "auto", "--device", "cpu", "--threads", str(THREADS),
               "-" if piped else str(wav)]
    env = {**os.environ, "SPEECH_NO_UPDATE_CHECK": "1"}
    started = time.perf_counter()
    result = subprocess.run(command, input=frames if piped else None, capture_output=True, env=env)
    elapsed = time.perf_counter() - started
    peak_mb = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024
    for line in result.stdout.decode("utf-8", errors="replace").splitlines():
        if line.strip():
            print(f"text: {line.strip()}")
    if result.returncode not in SPEECH_OK_EXIT_CODES:
        print(result.stderr.decode("utf-8", errors="replace").strip())
    print(json.dumps({
        "wav": str(wav), "input": "stdin" if piped else "file", "audioSeconds": round(duration, 2),
        "wallSeconds": round(elapsed, 2), "realtimeFactor": round(duration / elapsed, 1) if elapsed else None,
        "peakRssMB": round(peak_mb), "exit": result.returncode,
    }))
    return 0 if result.returncode in SPEECH_OK_EXIT_CODES else 1
