import argparse
import asyncio
import json
import os
import random
import re
import socket
import subprocess
import sys
import tempfile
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

MAX_CONCURRENCY = 3

_MMS_LOCK = threading.Lock()
_MMS_INFER_LOCK = threading.Lock()
_MMS_MODEL = None
_MMS_TOKENIZER = None
_OFFLINE_DETECTED = False


def _get_mms_khm():
    global _MMS_MODEL, _MMS_TOKENIZER
    with _MMS_LOCK:
        if _MMS_MODEL is None or _MMS_TOKENIZER is None:
            import torch
            from transformers import AutoTokenizer, VitsModel
            torch.set_num_threads(2)
            os.environ.setdefault("HF_HUB_OFFLINE", "1")
            try:
                _MMS_TOKENIZER = AutoTokenizer.from_pretrained("facebook/mms-tts-khm", local_files_only=True)
                _MMS_MODEL = VitsModel.from_pretrained("facebook/mms-tts-khm", local_files_only=True)
            except Exception:
                _MMS_TOKENIZER = AutoTokenizer.from_pretrained("facebook/mms-tts-khm")
                _MMS_MODEL = VitsModel.from_pretrained("facebook/mms-tts-khm")
            _MMS_MODEL.eval()
        return _MMS_MODEL, _MMS_TOKENIZER


def _synth_offline_mms_sync(text: str, voice: str, rate: str, pitch: str, out_path: str) -> bool:
    import numpy as np
    import soundfile as sf
    import torch

    model, tokenizer = _get_mms_khm()
    inputs = tokenizer(text, return_tensors="pt")
    with _MMS_INFER_LOCK:
        with torch.inference_mode():
            waveform = model(**inputs).waveform[0].cpu().numpy().astype(np.float32)

    sr = int(getattr(model.config, "sampling_rate", 16000) or 16000)
    v_low = str(voice or "").lower()
    pitch_factor = 0.90 if "piseth" in v_low or "guy" in v_low or "yunxi" in v_low else 1.07
    rate_mult = 1.0
    m_rate = re.match(r"([+-]?\d+)%", str(rate or "+0%").strip())
    if m_rate:
        rate_mult = max(0.6, min(1.8, 1.0 + int(m_rate.group(1)) / 100.0))

    # Fast pure-NumPy pitch & tempo resample (~2ms, zero CPU spike)
    eff_speed = pitch_factor * rate_mult
    if abs(eff_speed - 1.0) > 0.02 and len(waveform) > 16:
        new_len = max(16, int(len(waveform) / eff_speed))
        x_old = np.linspace(0.0, 1.0, num=len(waveform), dtype=np.float32)
        x_new = np.linspace(0.0, 1.0, num=new_len, dtype=np.float32)
        waveform = np.interp(x_new, x_old, waveform).astype(np.float32)

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp_wav = out_path + ".tmp_mms.wav"
    try:
        sf.write(tmp_wav, waveform, sr)
        cflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        proc = subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-i", tmp_wav, "-c:a", "libmp3lame", "-q:a", "6", out_path],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            creationflags=cflags,
        )
        if proc.returncode == 0 and os.path.exists(out_path) and os.path.getsize(out_path) > 200:
            return True
        sf.write(out_path, waveform, sr)
        return os.path.exists(out_path) and os.path.getsize(out_path) > 200
    finally:
        try:
            if os.path.exists(tmp_wav):
                os.remove(tmp_wav)
        except Exception:
            pass


def sanitize_tts_text(text: str, strict: bool = False, allow_cjk: bool = False) -> str:
    clean = str(text or "").encode("utf-8", errors="ignore").decode("utf-8", errors="ignore")
    clean = CTRL_RE.sub(" ", clean)
    clean = (STRIP_NOISE_ALL_RE if allow_cjk else STRIP_NOISE_KH_RE).sub(" ", clean)
    if strict:
        clean = (STRICT_KEEP_CJK_RE if allow_cjk else STRICT_KEEP_KH_RE).sub(" ", clean)
    return re.sub(r"\s+", " ", clean).strip()


async def _edge_stream_to_bytes(text: str, voice: str, rate: str, pitch: str) -> bytes:
    comm = edge_tts.Communicate(
        text=text,
        voice=voice,
        rate=rate,
        pitch=pitch,
        connect_timeout=8,
        receive_timeout=12,
    )
    buf = bytearray()
    async for message in comm.stream():
        if message.get("type") == "audio" and message.get("data"):
            buf.extend(message["data"])
    return bytes(buf)


async def synth_one(text: str, voice: str, rate: str, out_path: str, pitch: str = "+0Hz", retries: int = 3):
    global _OFFLINE_DETECTED
    allow_cjk = str(voice or "").lower().startswith("zh-")
    pronounce_re = PRONOUNCEABLE_CJK_RE if allow_cjk else PRONOUNCEABLE_KH_RE
    clean_text = sanitize_tts_text(text, strict=False, allow_cjk=allow_cjk)
    if not clean_text or not pronounce_re.search(clean_text):
        return False

    force_offline = os.environ.get("JOKO_OFFLINE") == "1"
    if force_offline:
        _OFFLINE_DETECTED = True

    if force_offline or _OFFLINE_DETECTED:
        if _MMS_MODEL is None:
            _get_mms_khm()
        ok = await asyncio.to_thread(_synth_offline_mms_sync, clean_text, voice, rate, pitch, out_path)
        if ok:
            return True

    strict_text = sanitize_tts_text(text, strict=True, allow_cjk=allow_cjk)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    last_err = None
    no_audio_only = True
    backoffs = (0.25, 0.6, 1.0)

    for attempt in range(retries):
        use_rate = rate if attempt < 2 else "+0%"
        use_pitch = pitch if attempt < 2 else "+0Hz"
        use_text = clean_text if attempt < 2 else (strict_text or clean_text)
        if not use_text or not pronounce_re.search(use_text):
            return False
        try:
            audio_bytes = await asyncio.wait_for(
                _edge_stream_to_bytes(use_text, voice, use_rate, use_pitch),
                timeout=14.0,
            )
            if len(audio_bytes) > 200:
                with open(out_path, "wb") as f:
                    f.write(audio_bytes)
                return True
            last_err = RuntimeError("Empty audio output from Edge-TTS")
        except Exception as exc:
            last_err = exc
            err_s = str(exc)
            if "No audio was received" not in err_s and "NoAudioReceived" not in type(exc).__name__:
                no_audio_only = False
            if any(k in err_s for k in ("Cannot connect", "getaddrinfo", "NameResolutionError", "ClientConnectorError", "Network is unreachable")):
                _OFFLINE_DETECTED = True
                break
        delay = backoffs[min(attempt, len(backoffs) - 1)] + random.uniform(0.05, 0.2)
        await asyncio.sleep(delay)

    # Offline fallback: ONLY when actually offline (never load PyTorch/MMS during online mode)
    if force_offline or _OFFLINE_DETECTED:
        try:
            if _MMS_MODEL is None:
                _get_mms_khm()
            ok = await asyncio.to_thread(_synth_offline_mms_sync, clean_text, voice, rate, pitch, out_path)
            if ok:
                return True
        except Exception:
            pass

    if no_audio_only:
        return False
    raise RuntimeError(f"Edge-TTS failed after {retries} attempts: {last_err}")


async def run_worker():
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue()
    sem = asyncio.Semaphore(MAX_CONCURRENCY)
    write_lock = asyncio.Lock()

    def stdin_reader():
        while True:
            raw_bytes = sys.stdin.buffer.readline()
            if not raw_bytes:
                break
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
        if os.environ.get("JOKO_OFFLINE") == "1":
            try:
                _get_mms_khm()
            except Exception:
                pass
        asyncio.run(run_worker())
    else:
        if not args.text or not args.out:
            print("Missing --text or --out", file=sys.stderr)
            sys.exit(1)
        asyncio.run(synth_one(args.text, args.voice, args.rate, args.out, args.pitch))
        print("OK")


if __name__ == "__main__":
    main()
