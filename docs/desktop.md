# Desktop studio

A local audiobook studio for English documents, presentations and web articles. Choose a file or paste the address of an article, then select **Create audiobook**. The studio produces a chaptered M4B, a transcript and an optional ZIP of chapter MP3s. Four English voices and three reading speeds are available in the interface.

## Run on Windows

Open **Launch.cmd** to use a prepared checkout. The browser connects to the studio at **127.0.0.1:7868**. The terminal runs the local worker and can stay minimized during a conversion.

For a fresh checkout, install 64-bit Python 3.11 or 3.12. Open **Setup.cmd** followed by **Launch.cmd**. Setup installs the Python environment, verifies the weights, and installs a compatible CPU vision runtime if needed. The first setup needs access to the package and model publishers. Subsequent file conversions run offline. Reading a live URL makes an HTTP request to that site.

Drag a file onto the drop area for automatic conversion. When using the file picker, choose a file and click **Create audiobook**. Use **Reading script** to inspect extracted passages, their page or slide references, and PDF page images. Pause to edit a passage. Resume reuses previously generated clips when their text, engine, voice and speed match. Save the results from the audiobook card. Use **Show in folder** to see the local job files.

## Input and reading behavior

| Source | Reading behavior |
| --- | --- |
| PDF | Native text, outline chapters, repeated header detection, column and paragraph ordering, and repair of common line-end word breaks. Image-only pages and large embedded figures go through local OCR. Bonsai can transcribe or describe uncertain images. Bookmarked endnotes are optional. |
| PowerPoint | PPTX uses authored slide order, title and body placeholders, notes, embedded tables, supported chart series and pictures. Hidden slides and repeated identical notes are skipped. Legacy PPT uses a local LibreOffice Impress installation for conversion. |
| Web / saved HTML | Uses article or main containers, link density, embedded article metadata and semantic ad/navigation filters. Short standalone sales prompts can go to Bonsai in a single batch. Editorial paragraphs outside the candidate set are preserved. Inside the selected article, authored captions and alt text take precedence. Up to four uncaptioned figures can be read from embedded images or same-origin image URLs. A site that requires login or client-side rendering may need a browser-saved PDF or HTML. |
| EPUB / DOCX | EPUB follows the spine. DOCX follows body paragraphs and title/heading styles. |
| TXT / Markdown / PNG / JPEG | Text paragraphs, Markdown chapter headings, or local OCR for page images. |

Image descriptions and complex layouts can need corrections. The reading script shows the source of each passage. Charts with unsupported encodings and unreadable figures produce review notes. The current narration is English. Text on rotating elements, complex vector diagrams, or highly designed slides can require manual review.

## Engines and performance

Kokoro v1.0 is the default narrator. A single warm ONNX session handles every utterance in a job. Narration splits at sentences or clauses where possible, inserts pauses between paragraphs and headings, and writes audio incrementally. MP3 export reuses the finished chapter audio.

Bonsai 2 2B uses the PQ2_0 weights and matched Q8_0 vision projector. Native document text goes directly into the narration script. The local model starts on demand, handles up to 12 suspected article promotions in one request, caches identical requests, and exits before narration starts. The cache stores the model response locally.

To compare voices on another machine, run the following from the project directory. Each benchmark writes comparable cold and warm samples and prints audio duration and render time. The optional Kitten trial needs the matching kittentts package and its publisher download on first use. Its output can be auditioned alongside Kokoro before choosing a production default. [KittenTTS Nano model and installation instructions](https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8)

    python scripts/voice_compare.py kokoro --output temp-space/voices
    python scripts/voice_compare.py compact --output temp-space/voices
    python scripts/voice_compare.py kitten --output temp-space/voices

## Model backups

The browser and desktop model backups live under **models/**. The manifest records byte counts, SHA-256 checksums and publisher URLs for the original assets. Setup restores the weights and voices from the pinned manifest. The compact Kokoro graph is a project-derived alternate. The manifest points to its source graph and the restore command rebuilds it using the pinned quantization dependencies. The source and compact graph share the voice pack. Model notices and the Apache-2.0 license are included in the same directory.

    python scripts/models.py verify
    python scripts/models.py restore
    python scripts/models.py runtime cuda

Runtime choices are cpu, vulkan and cuda. A prepared CUDA checkout can use its included local executable. The installer downloads checksum-pinned PrismML runtime releases for clean installations. CPU, Vulkan and CUDA runtime files are machine-local and excluded from Git.

To maintain a private second copy, sign in with the Hugging Face CLI and run the following with your account name. The mirror command checks exact weight hashes in the account's existing model repositories, uploads missing assets to a private model repository, verifies the uploaded hashes and prints revision-pinned download links. Its upload allowlist contains model assets, manifest and license notices.

    python scripts/models.py mirror --owner YOUR_ACCOUNT

## Command line

    python run.py inspect book.pdf --output reading-script.json
    python run.py render slides.pptx --output talk.m4b
    python run.py render https://example.org/article --output article.m4b
    python run.py serve --open

Set **FOLIO_DATA** to choose a permanent location for jobs, source copies, scripts, audio caches and exports. The Windows default is **%LOCALAPPDATA%\FolioAudio**. Other overrides include **FOLIO_MODELS**, **FOLIO_LLAMA**, **FOLIO_GPU_LAYERS**, **FOLIO_FFMPEG** and **FOLIO_SOFFICE**. Copying a checkout to another folder on this machine can preserve its shelf using **python scripts/install_copy.py --share-jobs DESTINATION**. Add **--with-history** to install the Git history and verified LFS objects into a fresh destination repository. Existing files with different contents are reported before copying.
