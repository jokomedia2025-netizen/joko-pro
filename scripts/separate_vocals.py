import argparse
import os
import sys
import numpy as np
import soundfile as sf

SAMPLE_RATE = 44100
CHUNK_SEC = 30.0
OVERLAP_SEC = 2.0


def separate_with_htdemucs_6s(input_wav: str, output_wav: str, cache_dir: str):
    os.makedirs(cache_dir, exist_ok=True)
    os.environ["TORCH_HOME"] = cache_dir

    import torch
    from demucs.pretrained import get_model
    from demucs.apply import apply_model

    print("PROGRESS:2", flush=True)
    audio, sr = sf.read(input_wav, dtype="float32", always_2d=True)
    if sr != SAMPLE_RATE:
        raise ValueError(f"Expected {SAMPLE_RATE} Hz WAV, got {sr} Hz")

    # Convert to stereo (2, N)
    if audio.shape[1] == 1:
        mix = np.repeat(audio.T, 2, axis=0)
    else:
        mix = audio[:, :2].T.copy()

    total_samples = mix.shape[1]
    if total_samples == 0:
        sf.write(output_wav, np.zeros((0, 2), dtype=np.float32), SAMPLE_RATE, subtype="PCM_16")
        print("PROGRESS:100", flush=True)
        return

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"PROVIDER:htdemucs_6s:{device.type}", flush=True)

    model = get_model("htdemucs_6s")
    model.eval()
    model.to(device)

    sources = list(model.sources)
    vocal_idx = sources.index("vocals") if "vocals" in sources else 3
    non_vocal_indices = [i for i in range(len(sources)) if i != vocal_idx]
    print("PROGRESS:10", flush=True)

    chunk_samples = int(CHUNK_SEC * SAMPLE_RATE)
    overlap_samples = int(OVERLAP_SEC * SAMPLE_RATE)
    step = chunk_samples - overlap_samples

    if total_samples <= chunk_samples:
        starts = [0]
    else:
        starts = list(range(0, total_samples - chunk_samples, step))
        last_start = total_samples - chunk_samples
        if starts[-1] != last_start:
            starts.append(last_start)

    fade_in = 0.5 * (1.0 - np.cos(np.pi * np.arange(overlap_samples, dtype=np.float32) / overlap_samples))
    fade_out = 1.0 - fade_in

    inst_acc = np.zeros((2, total_samples), dtype=np.float32)
    weight_acc = np.zeros(total_samples, dtype=np.float32)

    num_chunks = len(starts)
    with torch.inference_mode():
        for idx, start in enumerate(starts):
            end = min(start + chunk_samples, total_samples)
            valid_len = end - start
            seg = mix[:, start:end]

            # Normalize per chunk like Demucs reference to preserve gain stability
            ref = seg.mean(0)
            ref_mean = float(ref.mean())
            ref_std = float(ref.std())
            if ref_std < 1e-6:
                inst_seg = np.zeros_like(seg)
            else:
                norm_seg = (seg - ref_mean) / ref_std
                wav_tensor = torch.from_numpy(norm_seg).unsqueeze(0).to(device)  # [1, 2, T]
                # htdemucs_6s natively uses segment=7.8s internally when split=True (4GB VRAM safe)
                estimates = apply_model(
                    model,
                    wav_tensor,
                    device=device,
                    shifts=1,
                    split=True,
                    overlap=0.25,
                    progress=False,
                )[0]  # [6, 2, T]

                # Sum all 5 non-vocal stems (drums + bass + other + guitar + piano) for cleanest BGM/SFX
                inst_tensor = estimates[non_vocal_indices].sum(dim=0)
                inst_seg = inst_tensor.cpu().numpy() * ref_std + ref_mean

                del wav_tensor, estimates, inst_tensor
                if device.type == "cuda":
                    torch.cuda.empty_cache()

            w = np.ones(valid_len, dtype=np.float32)
            if idx > 0 and valid_len >= overlap_samples:
                w[:overlap_samples] *= fade_in
            if idx < num_chunks - 1 and valid_len >= overlap_samples:
                w[-overlap_samples:] *= fade_out

            inst_acc[:, start:end] += inst_seg * w[None, :]
            weight_acc[start:end] += w

            pct = 10 + int(((idx + 1) / num_chunks) * 86)
            print(f"PROGRESS:{min(pct, 96)}", flush=True)

    instrumental = np.clip(inst_acc / np.maximum(weight_acc[None, :], 1e-8), -1.0, 1.0)
    os.makedirs(os.path.dirname(os.path.abspath(output_wav)), exist_ok=True)
    sf.write(output_wav, instrumental.T, SAMPLE_RATE, subtype="PCM_16")
    print("PROGRESS:100", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Local PC AI Vocal Separator (htdemucs_6s)")
    parser.add_argument("--input", required=True, help="Input 44.1kHz stereo WAV path")
    parser.add_argument("--output", required=True, help="Output instrumental WAV path")
    parser.add_argument("--model", required=False, default="", help="Model directory or file path")
    args = parser.parse_args()

    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(script_dir)
    cache_dir = os.path.join(project_root, "models", "demucs")

    separate_with_htdemucs_6s(args.input, args.output, cache_dir)


if __name__ == "__main__":
    main()
