import argparse
import asyncio
import json
import os
import random
import re
import sys
import threading
import edge_tts

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
STRIP_NOISE_KH_RE = re.compile(r"[*_`~#♪♫🎵🎶\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f]")
STRIP_NOISE_ALL_RE = re.compile(r"[*_`~#♪♫🎵🎶]")
PRONOUNCEABLE_KH_RE = re.compile(r"[\u1780-\u17ffA-Za-z0-9]")
PRONOUNCEABLE_CJK_RE = re.compile(r"[\u1780-\u17ff\u4e00-\u9fffA-Za-z0-9]")
STRICT_KEEP_KH_RE = re.compile(r"[^\u1780-\u17ffA-Za-z0-9\s]")
STRICT_KEEP_CJK_RE = re.compile(r"[^\u1780-\u17ff\u4e00-\u9fffA-Za-z0-9\s]")

MAX_CONCURRENCY = 5


def sanitize_tts_text(text: str, strict: bool = False, allow_cjk: bool = False) -> str:
    clean = str(text or "").encode("utf-8", errors="ignore").decode("utf-8", errors="ignore")
    clean = CTRL_RE.sub(" ", clean)
    clean = (STRIP_NOISE_ALL_RE if allow_cjk else STRIP_NOISE_KH_RE).sub(" ", clean)
    if strict:
        clean = (STRICT_KEEP_CJK_RE if allow_cjk else STRICT_KEEP_KH_RE).sub(" ", clean)
    return re.sub(r"\s+", " ", clean).strip()


async def synth_one(text: str, voice: str, rate: str, out_path: str, pitch: str = "+0Hz", retries: int = 6):
    allow_cjk = str(voice or "").lower().startswith("zh-")
    pronounce_re = PRONOUNCEABLE_CJK_RE if allow_cjk else PRONOUNCEABLE_KH_RE
    clean_text = sanitize_tts_text(text, strict=False, allow_cjk=allow_cjk)
    if not clean_text or not pronounce_re.search(clean_text):
        return False

    strict_text = sanitize_tts_text(text, strict=True, allow_cjk=allow_cjk)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    last_err = None
    no_audio_only = True
    backoffs = (0.35, 0.8, 1.4, 2.2, 3.0, 4.0)

    for attempt in range(retries):
        use_rate = rate if attempt < 2 else "+0%"
        use_pitch = pitch if attempt < 2 else "+0Hz"
        use_text = clean_text if attempt < 2 else (strict_text or clean_text)
        if not use_text or not pronounce_re.search(use_text):
            return False
        try:
            comm = edge_tts.Communicate(text=use_text, voice=voice, rate=use_rate, pitch=use_pitch)
            await comm.save(out_path)
            if os.path.exists(out_path) and os.path.getsize(out_path) > 200:
                return True
            last_err = RuntimeError("Empty audio output from Edge-TTS")
        except Exception as exc:
            last_err = exc
            if "No audio was received" not in str(exc) and "NoAudioReceived" not in type(exc).__name__:
                no_audio_only = False
        delay = backoffs[min(attempt, len(backoffs) - 1)] + random.uniform(0.05, 0.25)
        await asyncio.sleep(delay)

    if no_audio_only:
        return False
    raise RuntimeError(f"Edge-TTS failed after {retries} attempts: {last_err}")


async def run_worker():
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue()
    sem = asyncio.Semaphore(MAX_CONCURRENCY)
    write_lock = asyncio.Lock()

    def stdin_reader():
        for raw_bytes in sys.stdin.buffer:
            line = raw_bytes.decode("utf-8", errors="replace").strip()
            if line:
                loop.call_soon_threadsafe(queue.put_nowait, line)
        loop.call_soon_threadsafe(queue.put_nowait, None)

    reader_thread = threading.Thread(target=stdin_reader, daemon=True)
    reader_thread.start()

    async def emit(obj):
        async with write_lock:
            print(json.dumps(obj, ensure_ascii=True), flush=True)

    async def handle_req(req):
        req_id = req.get("id")
        async with sem:
            try:
                produced = await synth_one(
                    text=str(req["text"]),
                    voice=str(req["voice"]),
                    rate=str(req.get("rate", "+0%")),
                    out_path=str(req["out"]),
                    pitch=str(req.get("pitch", "+0Hz")),
                )
                await emit({"id": req_id, "ok": True, "out": req["out"], "skipped": (not produced)})
            except Exception as exc:
                await emit({"id": req_id, "ok": False, "error": str(exc)})

    tasks = set()
    while True:
        line = await queue.get()
        if line is None:
            break
        try:
            req = json.loads(line)
        except Exception as exc:
            await emit({"ok": False, "error": f"Invalid JSON: {exc}"})
            continue

        if req.get("cmd") == "quit":
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            await emit({"ok": True, "quit": True})
            break

        task = asyncio.create_task(handle_req(req))
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser(description="Edge-TTS Parallel Synthesis Helper")
    parser.add_argument("--worker", action="store_true", help="Run parallel JSON-lines stdin/stdout worker")
    parser.add_argument("--text", help="Text to synthesize")
    parser.add_argument("--voice", default="km-KH-PisethNeural", help="Voice name")
    parser.add_argument("--rate", default="+0%", help="Speaking rate e.g. +15%")
    parser.add_argument("--pitch", default="+0Hz", help="Voice pitch e.g. +25Hz or -15Hz")
    parser.add_argument("--out", help="Output MP3 path")
    args = parser.parse_args()

    if args.worker:
        asyncio.run(run_worker())
    else:
        if not args.text or not args.out:
            print("Missing --text or --out", file=sys.stderr)
            sys.exit(1)
        asyncio.run(synth_one(args.text, args.voice, args.rate, args.out, args.pitch))
        print("OK")


if __name__ == "__main__":
    main()
