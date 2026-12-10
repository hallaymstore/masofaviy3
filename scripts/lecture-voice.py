"""Run an installed OvozAI TTS v1 ONNX model for one Uzbek audio segment."""
import io
import json
import sys
import wave

import numpy as np
import onnxruntime as ort


def render(model, data):
    ids = data["ids"]
    stress = data["stress"]
    if not 0 < len(ids) <= 512 or len(ids) != len(stress):
        raise ValueError("Unexpected token count")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    model = ort.InferenceSession(model, sess_options=options, providers=["CPUExecutionProvider"])
    output = model.run(["audio"], {
        "tokens": np.array([ids], dtype=np.int64),
        "stress": np.array([stress], dtype=np.int64),
        "voice": np.array([0], dtype=np.int64),
        "speed": np.array([1], dtype=np.float32),
        "pitch_shift": np.array([0], dtype=np.float32),
        "pitch_range": np.array([1], dtype=np.float32),
    })[0].ravel()
    if not 0 < len(output) <= 24_000 * 35 or not np.isfinite(output).all():
        raise ValueError("Unexpected output duration")
    samples = (np.clip(output, -1, 1) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(24_000)
        audio.writeframes(samples.tobytes())
    return buf.getvalue()


if __name__ == "__main__":
    sys.stdout.buffer.write(render(sys.argv[1], json.loads(sys.stdin.buffer.read(16384))))
