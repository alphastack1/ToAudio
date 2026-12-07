# Model notices

Bonsai 2 2B and the matched vision projector are PrismML's Apache-2.0 release of a quantized Qwen3.5-2B derivative. Both files are unmodified. The model card documents architecture, upstream authors and use. [Bonsai model card](https://huggingface.co/prism-ml/Ternary-Bonsai-2-2B-gguf)

Kokoro v1.0 is Hexgrad's 82M-parameter StyleTTS 2 derivative, distributed under Apache-2.0. The ONNX graph and voice vectors are from the thewh1teagle/kokoro-onnx v1.0 model release, with the graph conversion credited to taylorchu. The compact graph is modified by ToAudio contributors using ONNX Runtime dynamic quantization of MatMul, Gemm and LSTM operators. [Kokoro model card](https://huggingface.co/hexgrad/Kokoro-82M) · [ONNX distribution](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0)

Kokoro's training data acknowledgments include Koniwa TNC (CC BY 3.0) and SIWIS (CC BY 4.0). [Koniwa](https://github.com/koniwa/koniwa) · [SIWIS](https://datashare.ed.ac.uk/handle/10283/2353)

See APACHE-2.0.txt for the model license. The application license applies to ToAudio's own source. Dependencies and separately installed runtimes retain their respective licenses.

The browser uses PrismML's upstream-compatible Q2_0 language weights with the same Q8_0 vision projector. The browser narrator uses the ONNX Community's quantized Kokoro graph, tokenizer and four English voice vectors. The manifest records their upstream download links and checksums. [Browser Kokoro distribution](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX)
