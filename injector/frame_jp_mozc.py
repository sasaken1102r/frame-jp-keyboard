"""Kana-kanji conversion with Mozc and zenz, for the injector (frame_jp_keyboard_injector.py).

Two child processes, installed by install.sh in convert/ next to this script (sources in converter/):

- fjk-convert: Mozc's conversion engine and dictionary. It cuts a reading into segments, lists their
  candidates, predicts, and learns what was committed.
- fjk-rank: zenz, a small kana-kanji conversion language model. It picks, among Mozc's candidates,
  the ones that fit the sentence and the text before it (薬がよく効く / 話をよく聞く). Without it (or
  its model) conversion goes on with Mozc's own order.

The replies have the same shape as the injector's Anthy class, so the page does not know which
engine it talks to, and the injector falls back to libanthy when fjk-convert is missing or fails.
Learning data lives in ~/.local/share/frame-jp-keyboard/mozc (kept across updates). Everything runs
on the Frame, and nothing typed is ever logged.
"""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Callable

RUNTIME = Path(__file__).resolve().parent / "convert"
DEFAULT_CONVERTER = RUNTIME / "fjk-convert"
DEFAULT_RANKER = RUNTIME / "fjk-rank"
DEFAULT_MODEL = RUNTIME / "zenz-v3.2-small-Q5_K_M.gguf"
DEFAULT_PROFILE = Path.home() / ".local/share/frame-jp-keyboard/mozc"
# Separators of the line protocol (see converter/fjk_convert.cc).
UNIT = "\x1f"
RECORD = "\x1e"
LEARNED = "\x1d"
# The page gives up after 4 s (src/anthy-client.js); answer or fall back well before that.
REQUEST_TIMEOUT_SECONDS = 1.5
START_TIMEOUT_SECONDS = 3.0
# Stop trying after this many failures in a row (until the injector restarts).
MAX_FAILURES = 3
# One reply line: at most 50 candidates for each segment of a long reading.
REPLY_LIMIT_BYTES = 4 * 1024 * 1024
RANK_THREADS = 2
# How much of the text before the cursor the model sees (what zenz's own users send).
MAX_CONTEXT = 40
# Gets the files of RUNTIME (also run by install.sh, which goes on without them when it fails).
FETCH_SCRIPT = Path(__file__).resolve().parent / "fetch-convert.sh"
# Seconds before each try to get them; the last one repeats. Far apart, as a try may be 89 MB.
FETCH_DELAYS = (30, 300, 1800, 3 * 3600, 24 * 3600)


class MozcError(Exception):
    """The converter is missing, died, timed out or refused a request."""


def _field(value: object) -> str:
    """A text as one protocol field; control characters would break the framing."""
    text = str(value)
    if any(ord(c) < 0x20 for c in text):
        raise MozcError("control character in a request")
    return text


def to_katakana(text: str) -> str:
    """Hiragana to katakana, the script zenz reads."""
    return "".join(chr(ord(c) + 0x60) if "ぁ" <= c <= "ゖ" else c for c in text)


def encode_request(request: dict) -> str:
    """One page request as a protocol line (without the newline). Raises MozcError on a bad one."""
    op = request.get("op")
    reading = _field(request.get("reading", ""))
    lengths = ",".join(str(int(n)) for n in request.get("lengths") or []) or "-"
    if op == "convert":
        return "\t".join([op, reading, lengths])
    if op == "resize":
        return "\t".join([op, reading, lengths, str(int(request.get("index", 0))), str(int(request.get("delta", 0)))])
    if op == "predict":
        return "\t".join([op, reading])
    if op == "commit":
        return "\t".join([op, reading, lengths, UNIT.join(_field(t) for t in request.get("texts", []))])
    if op == "commitPrediction":
        return "\t".join([op, reading, _field(request.get("text", ""))])
    raise MozcError("unknown op")


def reply_body(line: str) -> tuple[bool, str]:
    """A reply line as (accepted, body). Raises MozcError when the program reports an error."""
    status, _, body = line.partition("\t")
    if status not in ("ok", "no"):
        raise MozcError(body or "bad reply")
    return status == "ok", body


def encode_pick(context: str, body: str) -> str:
    """The ranker's request for a converter's reply body (segments with their readings)."""
    segments = [record.split(UNIT) for record in body.split(RECORD)]
    reading = to_katakana("".join(s[0] for s in segments))
    before = "".join(c for c in context if ord(c) >= 0x20)[-MAX_CONTEXT:]
    # A segment without candidates still has its reading.
    return "\t".join(["pick", before, reading, RECORD.join(UNIT.join(s[1:] or s[:1]) for s in segments)])


def decode_segments(body: str, picks: list[int] | None = None) -> list[dict]:
    """The converter's segments for the page, with the picked candidate of each one moved first."""
    segments = []
    for index, record in enumerate(body.split(RECORD) if body else []):
        reading, *candidates = record.replace(LEARNED, "").split(UNIT)
        if picks and candidates:
            candidates.insert(0, candidates.pop(picks[index]))
        segments.append({"reading": reading, "candidates": candidates})
    return segments


async def fetch_missing(log: Callable[[str], None], script: Path = FETCH_SCRIPT, folder: Path = RUNTIME.parent,
                        delays: tuple[float, ...] = FETCH_DELAYS) -> bool:
    """Get the conversion files if install.sh could not, trying until it works. True when new files came."""
    attempt = 0
    while script.is_file():
        await asyncio.sleep(delays[min(attempt, len(delays) - 1)])
        attempt += 1
        try:
            process = await asyncio.create_subprocess_exec(
                "sh", str(script), str(folder), stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
            output = (await process.communicate())[0].decode("utf-8", errors="replace").split("\n")
        except OSError as error:
            log(f"cannot run {script.name}: {type(error).__name__}")
            return False
        if process.returncode == 0:
            return "installed" in output
        reason = next((line for line in reversed(output) if line.strip()), "no message")
        log(f"could not get the conversion files (try {attempt}): {reason}")
    return False


class LineProcess:
    """A child process that answers one line per request line, started when first needed."""

    def __init__(self, name: str, command: list[str], log: Callable[[str], None]) -> None:
        self._name = name
        self._command = command
        self._log = log
        self._process: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()
        self._failures = 0

    @property
    def available(self) -> bool:
        """Whether requests are worth sending (installed, and not failing over and over)."""
        return self._failures < MAX_FAILURES and os.access(self._command[0], os.X_OK)

    async def _exchange(self, line: str, timeout: float) -> str:
        process = self._process
        assert process is not None and process.stdin is not None and process.stdout is not None
        process.stdin.write(line.encode("utf-8") + b"\n")
        await process.stdin.drain()
        reply = await asyncio.wait_for(process.stdout.readline(), timeout)
        if not reply.endswith(b"\n"):
            raise MozcError("exited")
        return reply[:-1].decode("utf-8", errors="replace")

    async def _start(self) -> None:
        if self._process is not None and self._process.returncode is None:
            return
        self._process = await asyncio.create_subprocess_exec(
            *self._command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=REPLY_LIMIT_BYTES)
        if await self._exchange("hello", START_TIMEOUT_SECONDS) != "ok":
            raise MozcError("unexpected greeting")

    async def _stop(self) -> None:
        process, self._process = self._process, None
        if process is not None and process.returncode is None:
            process.kill()
            await process.wait()

    async def ask(self, line: str, unless: Callable[[], bool] | None = None) -> str | None:
        """Send one line and return the reply (None when `unless` says so once it is our turn)."""
        async with self._lock:
            if unless is not None and unless():
                return None
            try:
                await self._start()
                reply = await self._exchange(line, REQUEST_TIMEOUT_SECONDS)
            except (MozcError, OSError, ValueError, asyncio.TimeoutError) as error:
                self._failures += 1
                self._log(f"{self._name} failed ({type(error).__name__}), {self._failures} in a row")
                await self._stop()
                raise MozcError(f"{self._name} failed") from error
            except asyncio.CancelledError:
                # The reply would be read by the next request: start over with a new process.
                await self._stop()
                raise
            self._failures = 0
            return reply

    async def close(self) -> None:
        """Stop the process (it also exits by itself when the injector goes away)."""
        async with self._lock:
            await self._stop()


class Mozc:
    """Serves the page's conversion requests with fjk-convert and fjk-rank."""

    def __init__(self, log: Callable[[str], None], converter: Path = DEFAULT_CONVERTER, ranker: Path = DEFAULT_RANKER,
                 model: Path = DEFAULT_MODEL, profile: Path = DEFAULT_PROFILE) -> None:
        self._profile = profile
        self._model = model
        self._converter = LineProcess("fjk-convert", [str(converter), f"--profile={profile}"], log)
        self._ranker = LineProcess("fjk-rank", [str(ranker), str(model), str(RANK_THREADS)], log)
        self._newest = 0

    @property
    def available(self) -> bool:
        """Whether conversions are worth sending here."""
        return self._converter.available

    @property
    def ranks(self) -> bool:
        """Whether the language model takes part."""
        return self._ranker.available and self._model.is_file()

    async def start(self) -> bool:
        """Start both programs, so that the first key does not wait; False when conversion cannot work."""
        if not self.available:
            return False
        try:
            self._profile.mkdir(mode=0o700, parents=True, exist_ok=True)
            await self._converter.ask("hello")
        except (MozcError, OSError):
            return False
        if self.ranks:
            try:
                await self._ranker.ask("hello")
            except MozcError:
                pass  # logged; Mozc's own order is used
        return True

    async def _rank(self, context: str, body: str) -> list[int] | None:
        """The candidate to put first in every segment, or None to keep Mozc's order."""
        self._newest += 1
        mine = self._newest
        if not body or not self.ranks:
            return None
        try:
            # While typing, a request that waited behind another may be outdated already: skip it.
            reply = await self._ranker.ask(encode_pick(context, body), unless=lambda: self._newest != mine)
            if reply is None:
                return None
            picks = [int(n) for n in reply_body(reply)[1].split(",")]
        except (MozcError, ValueError):
            return None
        counts = [max(1, record.count(UNIT)) for record in body.split(RECORD)]
        valid = len(picks) == len(counts) and all(0 <= p < n for p, n in zip(picks, counts))
        return picks if valid else None

    async def handle(self, request: dict) -> dict:
        """Serve one request from the page. Raises MozcError when it cannot (use another engine)."""
        op = str(request.get("op"))
        if op == "hello":
            return {"ok": True, "version": 1}
        accepted, body = reply_body(await self._converter.ask(encode_request(request)) or "")
        if op in ("convert", "resize"):
            picks = await self._rank(str(request.get("context") or ""), body)
            return {"ok": True, "segments": decode_segments(body, picks)}
        if op == "predict":
            return {"ok": True, "predictions": body.split(UNIT) if body else []}
        return {"ok": accepted}

    async def close(self) -> None:
        """Stop both programs."""
        await self._converter.close()
        await self._ranker.close()
