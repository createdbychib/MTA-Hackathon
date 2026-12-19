# Third-party files in /public/wake

- `melspectrogram.onnx`, `embedding_model.onnx` — feature-extraction models from
  openWakeWord (https://github.com/dscripka/openWakeWord, release v0.5.1),
  Apache License 2.0. The embedding model re-implements Google's
  speech_embedding model (TensorFlow Hub, Apache License 2.0).
  MTA uses only these shared feature models. It does not use openWakeWord's
  pre-trained wake-word models, which have a different licence (CC BY-NC-SA 4.0).
- `ort/*` — ONNX Runtime Web (https://github.com/microsoft/onnxruntime), MIT
  License. This folder is copied from `node_modules` by `scripts/copy-wake-runtime.mjs`
  and is not committed.

`capture-worklet.js` is MTA's own code.
