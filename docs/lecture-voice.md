# Interactive lecture voice playback

Lecture Studio always keeps written drafts readable. Playback lists only real installed device voices tagged Uzbek `uz-*` and explicitly marked local by the browser. No non-Uzbek default, fake speaker names, remote browser voices, or third-party API is used for private drafts.

Optional server synthesis provides one genuine Uzbek OvozAI v1 voice when the university administrator installs it on the same server. Verify the model and its phonemizer before enabling. Use the [Apache 2.0 model repository](https://huggingface.co/ali10x/ovoz-tts-v1); it supplies `ovoz-tts-v1.onnx`, `uz-frontend.mjs`, and its license. Keep them in a deployment-owned, read-only, non-public directory. The model is not committed into the application. Use a dedicated Python virtual environment with CPU `onnxruntime` and `numpy` from the organization's reviewed package sources, then configure:

```ini
LECTURE_VOICE_MODEL_DIR=/opt/masofaviy3/ovoz-tts-v1
LECTURE_VOICE_PYTHON=/opt/masofaviy3/lecture-voice-venv/bin/python
```

Deploy the full repository, including the renderer in `scripts/lecture-voice.py`. Restart only the V3 service after standard staging verification. Test one Uzbek section in Lecture Studio. Two processes at a time and one per authenticated account prevent synthesis requests from consuming the classroom server. Text and WAV are not persisted by this module, and no text is sent to any outside provider. Do not use synthetic voice labels for speakers the device/server doesn't actually provide. If an additional service (e.g. Azure Madina/Sardor) is later proposed, get separate approval before routing any private data off the university server.
