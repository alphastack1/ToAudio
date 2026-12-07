# ToAudio

[![Give paper a voice. Read and narrated by local AI. An open book turns into a sound wave.](browser/toaudio-share.jpg)](https://toaudio.xyz/)

Turn PDFs, articles and slide decks into **chaptered MP3 audiobooks**. Two models run in your browser. **Bonsai** checks the reading text against the source and helps set the pacing. **Kokoro** reads it aloud in the voice you choose.

**[Open ToAudio](https://toaudio.xyz/)** · [Try the Apollo PDF](examples/apollo-11.pdf) · [Hear the MP3 (2:13)](https://raw.githubusercontent.com/alphastack1/ToAudio/main/examples/apollo-11.mp3)

## Listen to a real example

NASA’s July 1969 Apollo 11 press kit opens with the plan for landing two astronauts on the Moon. The typewritten scan is easy to read by eye. Its PDF text layer can pull apart ordinary words such as **States** and **will**.

| Try it | What to listen for |
| --- | --- |
| [Two original press-kit pages · PDF](examples/apollo-11.pdf) | The opening sentence should read “The United States will launch a three-man spacecraft…” as continuous speech. |
| [Audiobook · MP3, 2 min 13 sec](examples/apollo-11.mp3) | Listen for the pause before the lunar plaque inscription. Open the file in a player that displays artwork to see the first printed page. |

The example includes an excerpt from NASA’s press kit and a locally generated narration. [Original NASA press kits](https://science.nasa.gov/resource/apollo-press-kits/)

## Run the browser studio

With Python 3.11 or later installed, run this from the project folder. On Windows, double-click **Launch-Browser.cmd** for the same result.

```sh
python scripts/build_browser.py --serve --open
```

Open **http://127.0.0.1:7870** in a current desktop browser. Choose a document, paste text, or select **Article URL**. The source waits until you click **Create audiobook**. First use downloads the selected models. Keep the tab open while it works.

A preview becomes playable during narration. When the book finishes, the studio starts an MP3 download and keeps a copy under **Your audiobooks**. Use **Download MP3** if the browser holds the automatic download.

![The studio in dark mode with smart reading enabled and a finished audiobook on the shelf](docs/images/studio.png)

## How a page becomes speech

```mermaid
flowchart TD
    A["Document or article"] --> B["Read text, structure and layout"]
    B --> C{"Is the text legible and ordered?"}
    C -->|Yes| E["Proofread the narration text"]
    C -->|Uncertain or scanned| D["Check pixels with OCR or Bonsai"]
    D --> E
    E --> F["Set chapter breaks, pauses and delivery"]
    F --> G["Narrate with Kokoro"]
    G --> H["Write MP3, chapter markers and cover"]
```

Bonsai smart reading is on by default. It proofreads in batches, checks selected PDF pages against their rendered image, and looks for article clutter. If a correction has too little support, the studio keeps the available wording and offers it for optional review. **Narration text** shows each passage and its source. You can edit a passage and regenerate the audio.

![The narration text for the Apollo press kit, showing source pages and editable passages](docs/images/narration.png)

| Source | What the browser reads |
| --- | --- |
| PDF | Embedded words, outlines and page geometry. Local OCR helps with scanned or damaged text. Repeated headers, footers and split words are checked before narration. |
| PowerPoint (.pptx) | Visible slides, headings, text, notes, tables and supported charts. Embedded pictures get full-resolution OCR where needed, and visual descriptions are grouped. Save legacy .ppt files as .pptx or PDF first. |
| Web article or saved HTML | Article text, headings and captions. Navigation, advertising and promotional blocks are filtered. For sites that block browser access, use saved HTML, a PDF, or pasted text. |
| EPUB and Word (.docx) | EPUB reading order and section titles, or Word paragraphs and heading styles. |
| Text, Markdown, PNG and JPEG | Paragraphs and Markdown headings, or OCR for a page image. |

## Covers and the shelf

The cover travels **inside the MP3**. ToAudio uses an embedded EPUB cover, an Office document thumbnail, the first PDF page, or the input image. For an article it can use an embedded image or a lead image from the publisher’s own origin. A slide deck without a saved preview can supply its first visible slide’s illustration or heading. Sources without usable artwork get a title cover.

For published books, turn on **Reading options → Find book covers online** to try an edition match. The browser sends a checksum-validated ISBN to Open Library. It falls back to local artwork when a cover is missing, the service is unavailable, or the browser blocks the request. On an older shelf item, **Download MP3** adds the cover to the export using the saved source. [Open Library Covers API](https://openlibrary.org/dev/docs/api/covers)

**Delete** removes one book’s source copy, script, cover, preview and finished audio from the browser. **Delete all** clears the shelf. Both ask for confirmation. Emptying the shelf also frees the shared speech-clip cache. Your original files, downloaded MP3s and reusable model downloads stay on your device.

## What runs locally

Extraction, OCR, language-model inference, speech synthesis and MP3 encoding run in the browser. A static host serves the interface. First use fetches model weights and runtime files from their publishers. Opening a live article contacts that site. Online cover matching is off by default.

![First-use browser model sizes in decimal MB: Kokoro 92.4, Bonsai text 546.7 and the optional vision projector 364.7](docs/images/model-downloads.svg)

These are file sizes from the pinned manifest. The selected voice adds about 0.52 MB. The visual projector loads when image inference is needed. Browser storage can reuse downloaded models and previously synthesized passages. [Model manifest](models/manifest.json)

**Reading options → CPU budget** defaults to **Maximum (100%)** for new browsers. Bonsai requests every CPU thread the browser makes available and retries with fewer threads if allocation fails. Its progress shows the active thread count and tokens per second. Kokoro starts with one narrator and tries more on devices with enough memory. It scales back if playback generation slows down or the page becomes unresponsive. Choose **Balanced (50%)** or **High (75%)** to leave room for other work. The studio remembers your selection for the next book. The narrator currently supports English.

## Build and contribute

| Directory | Purpose |
| --- | --- |
| [browser/](browser/) | Browser entry point, importers, proofreading, narration workers, local storage and MP3 export |
| [src/folio/](src/folio/) | Optional Python desktop studio and CLI, plus shared styling and theme |
| [models/](models/) | Pinned model URLs, checksums and license notices |
| [scripts/](scripts/) | Static build, model verification and portable checkout tools |
| [tests/](tests/) | Browser logic, publishing and desktop regression tests |
| [examples/](examples/) · [docs/](docs/) | Listen-along example, screenshots and desktop instructions |

Build a static site with **python scripts/build_browser.py** and publish **dist/browser/**. The included Netlify configuration sets the build command, publish directory and cross-origin isolation headers. The hosted site serves a small application shell. Inference runs on the visitor’s device. The build refreshes the current versioned assets each time.

The browser downloads its models directly from their publishers. For a desktop installation, **Setup.cmd** restores and verifies the model files. The manifest records the publisher URLs, byte sizes and SHA-256 hashes. [Model notices](models/NOTICE.md)

Run the browser checks with **node --test tests/browser-*.test.mjs**. With the desktop dependencies installed, run **python -m unittest discover -s tests -v**. After restoring the desktop models, to prepare a portable source copy run **python scripts/install_copy.py --source-only PATH_TO_EMPTY_FOLDER**. It copies source, documentation, examples and model backups, leaving local jobs, runtimes, test downloads and Git history in the working checkout.

For desktop setup, chaptered M4B export, CLI examples and model restoration, see the [desktop guide](docs/desktop.md).

[Repository license](LICENSE) · [Original source notice](LICENSE-MIT) · [Model licenses and acknowledgments](models/NOTICE.md)
