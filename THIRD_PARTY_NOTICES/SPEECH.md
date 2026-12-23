# Optional local speech: rights and redistribution boundaries

Promi's local-speech worker asks `uv run --script` for `kokoro-onnx==0.6.1`.
Only that top-level distribution is pinned; its Python/native transitive environment is not.
The packaging definitions do not bundle that environment or the downloaded model/voice files.
This review does not disable spoken replies or change the local-voice opt-in.

## Exact downloads

Release: https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0

| File | Bytes | SHA-256 required by Promi |
| --- | ---: | --- |
| `kokoro-v1.0.int8.onnx` | 92,361,271 | `6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb` |
| `voices-v1.0.bin` | 28,214,398 | `bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d` |

The release describes the int8 model as the optimized conversion from
https://github.com/taylorchu/kokoro-onnx/releases/tag/v0.2.0 and the voices file as NumPy style
vectors (26 voices), linking the upstream Kokoro voice list. The fetched release metadata's
SHA-256 is `6331e5c4303ea53e71efa068849f3beacef3337d17ecfea722a442fcaa9eab4e`.
No model bytes were downloaded or inference performed. These hashes establish expected
integrity, **not a license grant**; GitHub release assets can be replaced independently of a tag.

The kokoro-onnx 0.6.1 published description distinguishes MIT code from Apache-2.0 model weights.
The upstream model card at
https://huggingface.co/hexgrad/Kokoro-82M/blob/f3ff3571791e39611d31c381e3a41a3af07b4987/README.md
also declares Apache-2.0 and identifies v1.0 (2025-01-27). Its complete text and the corresponding
VOICES.md are retained in this collection as supporting attribution/evidence. The model card's
SHA-256 is `91dcabced89db6f109b8786642f50402d3ee87450e8189589b6f85520e7f4d78`;
VOICES.md is `ec7e4941ad7e194af61e3455928528a9ff5360c7c505e412efab27d6a69ea106`.
The card attributes architecture to Li et al / StyleTTS2 and training to `@rzvzn`.
Its Creative Commons attribution identifies:

- Koniwa `tnc`: https://github.com/koniwa/koniwa — CC BY 3.0,
  https://creativecommons.org/licenses/by/3.0/deed.ja (less than one hour in the training data).
- SIWIS: https://datashare.ed.ac.uk/handle/10283/2353 — CC BY 4.0,
  https://datashare.ed.ac.uk/bitstream/handle/10283/2353/license_text (less than eleven hours).

**Remaining model/voice gate:** these upstream statements support the Apache model-license
association, but do not independently prove the complete conversion/voice-vector rights chain
for the two exact release assets. Confirm applicable conversion and voice terms, any additional
NOTICE/attributions, and retain them before mirroring or bundling either asset. Do not label the
voices file MIT merely because the Python implementation is MIT, or assert that all training
rights were independently verified. Download-on-use is distinct from bundling, not an exemption
from applicable terms.

## Python runtime

The exact 0.6.1 wheel was inspected without installing or executing it:
https://files.pythonhosted.org/packages/60/e1/a27e5a70a525a5ee1fd5357596f07b724d02ff317f134e86cb6e3d9db968/kokoro_onnx-0.6.1-py3-none-any.whl

Its SHA-256 matches PyPI metadata:
`50c8de4950d601df41428ee5462a48c8a78bef441bf671f2492e070ef44d8a32`.
The original wheel MIT license, including copyright, is retained in `manifest.json` / `texts/`.
The wheel declares Python >=3.10,<3.14 and these default dependencies:

- `espeakng-loader>=0.2.4`
- `numpy>=2.0.2`
- `onnxruntime>=1.20.1`
- `phonemizer>=3.4.0`

The GPU extra adds conditional `onnxruntime-gpu`; Promi's inline declaration does not request it.
The worker's broader Python range is not proof that the top-level package supports Python 3.14.

This is **not a resolved transitive inventory**. For example, PyPI's 3.4.0 phonemizer metadata
explicitly declares GPLv3-or-later and default dependencies joblib, attrs, dlinfo and
typing-extensions. NumPy/ONNX Runtime wheels can contain additional native libraries and notices;
espeakng-loader introduces an eSpeak NG native licensing/source-availability review. An MIT
kokoro-onnx entry does not relicense that environment. Do not conclude that Promi as a whole
must change license merely from a dependency declaration; assess the actual distribution and
integration rather than claiming legal advice here.

**Remaining Python gate:** select each supported OS/architecture/Python version, obtain a frozen
resolution (including wheel hashes, environment markers and native subcomponents), collect its
actual legal files and review any GPL/source-availability obligations before redistribution.
No environment was resolved or installed in this task, and no existing private user cache was
inventoried. A metadata-only lower-bound list is not silently substituted for what uv will
resolve later. An isolated resolution/download review needs a separate explicitly scoped step;
it must not install into the live checkout or start the speech worker.

uv itself is an external executable discovered on the user's PATH, not bundled here. If a future
installer includes uv, Python, models or cached wheels, add their exact licenses and platform
notices to that installer's distribution review. Browser/device speech is supplied by the host
platform and is not this downloaded model stack.
