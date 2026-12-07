const cdn = "https://cdn.jsdelivr.net/npm";
const gguf =
  "https://huggingface.co/prism-ml/Ternary-Bonsai-2-2B-gguf/resolve/683f7be2629342a50987627b40881e54761a2430";
export const assets = {
  pdf: cdn + "/pdfjs-dist@4.10.38/build/pdf.min.mjs",
  pdfWorker: cdn + "/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs",
  zip: cdn + "/fflate@0.8.2/esm/browser.js",
  readability: cdn + "/@mozilla/readability@0.6.0/Readability.js",
  ocr: cdn + "/tesseract.js@6.0.1/dist/tesseract.min.js",
  ocrWorker: cdn + "/tesseract.js@6.0.1/dist/worker.min.js",
  ocrCore: cdn + "/tesseract.js-core@6.0.0",
  ocrLanguage: "https://tessdata.projectnaptha.com/4.0.0",
  kokoro: cdn + "/kokoro-js@1.2.1/dist/kokoro.web.js",
  llama: cdn + "/@wllama/wllama@4.0.0/esm/index.js",
  llamaWasm: cdn + "/@wllama/wllama@4.0.0/esm/wasm/wllama.wasm",
  llamaCompat: cdn + "/@wllama/wllama@4.0.0/compat/wasm/wllama.wasm",
  language: gguf + "/Ternary-Bonsai-2-2B-Q2_0.gguf",
  projector: gguf + "/Ternary-Bonsai-2-2B-mmproj-Q8_0.gguf",
  ffmpeg: cdn + "/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.js",
  ffmpegWasm: cdn + "/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.wasm",
};
export async function localAssets() {
  if (!["localhost", "127.0.0.1"].includes(location.hostname)) return;
  try {
    const r = await fetch(
      new URL("./vendor-local/paths.json", import.meta.url),
    );
    if (r.ok)
      for (const [k, v] of Object.entries(await r.json())) {
        const url = new URL(v, import.meta.url);
        if (Object.hasOwn(assets, k) && url.origin === location.origin)
          assets[k] = url.href;
      }
  } catch {}
}
export function loadScript(url) {
  return new Promise((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = url;
    tag.crossOrigin = "anonymous";
    tag.onload = resolve;
    tag.onerror = () =>
      reject(
        new Error(
          "Could not load " +
            new URL(url).pathname.split("/").pop() +
            ". Check the connection and retry.",
        ),
      );
    document.head.append(tag);
  });
}
export async function cachedFile(url, report) {
  const cache = await caches.open("folio-models-v1");
  const cached = await cache.match(url);
  if (cached) {
    report("Opening cached " + url.split("/").pop());
    return new File([await cached.blob()], url.split("/").pop());
  }
  const r = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!r.ok) throw Error("Model download returned HTTP " + r.status);
  const total = Number(r.headers.get("content-length")) || 0;
  let got = 0;
  const stream = r.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        got += chunk.length;
        report("Downloading " + url.split("/").pop(), got, total, "bytes");
        controller.enqueue(chunk);
      },
    }),
  );
  const stored = new Response(stream, { headers: r.headers });
  await cache.put(url, stored);
  return new File(
    [await (await cache.match(url)).blob()],
    url.split("/").pop(),
  );
}
