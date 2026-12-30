"""Tests of injector/frame_jp_mozc.py with fake child processes. Run: python3 test/test_mozc.py"""
import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "injector"))
import frame_jp_mozc as mozc  # noqa: E402

# Stand-ins for fjk-convert and fjk-rank: canned replies by the start of the request line.
FAKE = """import sys, time
for line in sys.stdin.buffer:
    line = line.decode().rstrip("\\n")
    if line == "hello": reply = "ok"
    elif line.startswith("convert\\tしぬ"): sys.exit(1)
    elif line.startswith("convert\\tおそい"): time.sleep(5)
    elif line.startswith("convert"): reply = "ok\\tほてるに\\x1fホテルに\\x1eとまる\\x1f\\x1d止まる\\x1f泊まる"
    elif line.startswith("predict"): reply = "ok\\t天気\\x1f点"
    elif line.startswith("commit"): reply = "no"
    elif line.startswith("pick\\tだめ"): reply = "error\\tdecode"
    elif line.startswith("pick\\tへん"): reply = "ok\\t0,9"
    elif line.startswith("pick"): reply = "ok\\t0,1"
    else: reply = "error\\tunknown op"
    sys.stdout.buffer.write((reply + "\\n").encode()); sys.stdout.buffer.flush()
"""


class Fake(mozc.LineProcess):
    """A LineProcess whose command is this Python running FAKE."""

    def __init__(self, folder: Path, logs: list) -> None:
        script = folder / "fake.py"
        script.write_text(FAKE, encoding="utf-8")
        super().__init__("fake", [sys.executable, str(script)], logs.append)


class FetchTest(unittest.IsolatedAsyncioTestCase):
    async def fetch(self, script: str) -> tuple[bool, list, int]:
        """Run fetch_missing with a stand-in script; its result, the log and how often it ran."""
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            (folder / "fetch.sh").write_text('echo x >> "$1/runs"\n' + script, encoding="utf-8", newline="\n")
            logs: list = []
            done = await mozc.fetch_missing(logs.append, folder / "fetch.sh", folder, delays=(0, 0.01))
            return done, logs, len((folder / "runs").read_text().split())

    async def test_it_tries_again_until_the_files_come(self) -> None:
        done, logs, runs = await self.fetch('[ "$(wc -l < "$1/runs")" -ge 3 ] && echo installed && exit 0\necho "curl: 404" >&2; exit 1\n')
        self.assertEqual((done, runs, len(logs)), (True, 3, 2))
        self.assertIn("(try 1): curl: 404", logs[0])

    async def test_files_that_are_there_already_change_nothing(self) -> None:
        self.assertEqual(await self.fetch("exit 0\n"), (False, [], 1))


class MozcTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        folder = Path(self.folder.name)
        self.logs: list = []
        self.model = folder / "model.gguf"
        self.model.touch()
        self.mozc = mozc.Mozc(self.logs.append, model=self.model, profile=folder / "profile")
        self.mozc._converter = Fake(folder, self.logs)
        self.mozc._ranker = Fake(folder, self.logs)

    async def asyncTearDown(self) -> None:
        await self.mozc.close()
        self.folder.cleanup()

    async def convert(self, **fields) -> list:
        reply = await self.mozc.handle({"op": "convert", "reading": "ほてるにとまる", **fields})
        return [s["candidates"] for s in reply["segments"]]

    async def test_model_pick_comes_first_and_the_marker_is_removed(self) -> None:
        self.assertTrue(await self.mozc.start())
        self.assertEqual(await self.convert(), [["ホテルに"], ["泊まる", "止まる"]])

    async def test_mozc_order_without_a_usable_pick(self) -> None:
        plain = [["ホテルに"], ["止まる", "泊まる"]]
        self.assertEqual(await self.convert(context="だめ"), plain)
        self.assertEqual(await self.convert(context="へん"), plain)
        self.model.unlink()
        self.assertEqual(await self.convert(), plain)

    async def test_only_the_newest_of_waiting_requests_is_ranked(self) -> None:
        results = await asyncio.gather(*(self.convert() for _ in range(4)))
        self.assertEqual(results[-1][1][0], "泊まる")
        self.assertTrue(any(r[1][0] == "止まる" for r in results[:-1]))

    async def test_predictions_and_refused_commits(self) -> None:
        self.assertEqual((await self.mozc.handle({"op": "predict", "reading": "てん"}))["predictions"], ["天気", "点"])
        self.assertEqual(await self.mozc.handle({"op": "commit", "reading": "あ", "lengths": [1], "texts": ["亜"]}), {"ok": False})

    async def test_a_crash_or_a_hang_raises_and_the_next_request_works(self) -> None:
        for reading in ("しぬ", "おそい"):
            with self.assertRaises(mozc.MozcError):
                await self.mozc.handle({"op": "convert", "reading": reading})
            self.assertEqual((await self.convert())[1][0], "泊まる")
        self.assertFalse(any("しぬ" in line or "おそい" in line for line in self.logs))

    async def test_gives_up_after_repeated_failures(self) -> None:
        for _ in range(mozc.MAX_FAILURES):
            with self.assertRaises(mozc.MozcError):
                await self.mozc.handle({"op": "convert", "reading": "しぬ"})
        self.assertFalse(self.mozc.available)

    async def test_control_characters_never_reach_the_protocol(self) -> None:
        with self.assertRaises(mozc.MozcError):
            await self.mozc.handle({"op": "convert", "reading": "あ\nhello"})
        self.assertEqual(mozc.encode_pick("一\n二", "あ\x1f亜").split("\t")[1:], ["一二", "ア", "亜"])


if __name__ == "__main__":
    unittest.main()
