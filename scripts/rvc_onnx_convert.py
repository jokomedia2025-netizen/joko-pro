import argparse
import os
import sys


def convert_with_rvc_onnx(
    input_wav: str,
    output_wav: str,
    model_path: str,
    f0_up_key: int = 0,
    models_dir: str | None = None,
) -> bool:
    """
    Convert an input WAV/MP3 file using tts-with-rvc-onnx (OnnxRVCConverter).
    Returns True on success, False if tts_with_rvc is not installed.
    """
    os.makedirs(os.path.dirname(os.path.abspath(output_wav)), exist_ok=True)
    if models_dir is None:
        models_dir = os.path.dirname(os.path.abspath(model_path))

    # Automatically pick up matching .index file if placed next to the .onnx model
    stem, _ = os.path.splitext(model_path)
    candidate_index = f"{stem}.index"
    index_path = candidate_index if os.path.exists(candidate_index) else ""

    try:
        from tts_with_rvc.converter_onnx import OnnxRVCConverter  # type: ignore

        converter = OnnxRVCConverter(
            model_path=model_path,
            device="cpu",
            models_dir=models_dir,
        )
        try:
            converter.convert(
                input_path=input_wav,
                output_path=output_wav,
                pitch=int(f0_up_key),
                index_path=index_path,
                f0_method="pm",
            )
        finally:
            if hasattr(converter, "close"):
                converter.close()
        return os.path.exists(output_wav) and os.path.getsize(output_wav) > 200
    except ImportError:
        return False


def main():
    parser = argparse.ArgumentParser(description="RVC ONNX Voice Conversion Helper")
    parser.add_argument("--check", action="store_true", help="Check if tts_with_rvc ONNX backend is installed")
    parser.add_argument("--input", help="Input audio path")
    parser.add_argument("--output", help="Output WAV path")
    parser.add_argument("--model", help="Path to .onnx RVC model")
    parser.add_argument("--models-dir", default=None, help="Directory for shared ContentVec vec-768-layer-12.onnx")
    parser.add_argument("--f0-up-key", type=int, default=0, help="Pitch shift in semitones")
    args = parser.parse_args()

    if args.check:
        import importlib.util

        if importlib.util.find_spec("tts_with_rvc") and importlib.util.find_spec("onnxruntime"):
            print("RVC_ONNX_OK:tts_with_rvc")
            sys.exit(0)
        print("RVC_ONNX_MISSING")
        sys.exit(1)

    if not args.input or not args.output or not args.model:
        print("Missing --input, --output, or --model", file=sys.stderr)
        sys.exit(1)

    ok = convert_with_rvc_onnx(args.input, args.output, args.model, args.f0_up_key, args.models_dir)
    if not ok:
        print("RVC ONNX backend not installed or conversion failed", file=sys.stderr)
        sys.exit(2)
    print("OK")


if __name__ == "__main__":
    main()
