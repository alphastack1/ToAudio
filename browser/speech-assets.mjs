export const speechModel = "onnx-community/Kokoro-82M-v1.0-ONNX";
const graph = "onnx/model_quantized.onnx";
const base = "https://huggingface.co/" + speechModel + "/resolve/";
const key = base + "main/" + graph;
const pinned = base + "1939ad2a8e416c0acfeecc08a694d14ef25f2231/" + graph;
const graphBytes = 92361116;

export async function hasSpeechGraph() {
  if (!globalThis.caches || !(await caches.has("transformers-cache")))
    return false;
  return Boolean(await (await caches.open("transformers-cache")).match(key));
}

// Kokoro 1.2.1 looks up this exact URL in the Transformers.js Cache Storage.
// Acquire the same lock across tabs so simultaneous jobs share one transfer.
export async function prepareSpeechGraph(report) {
  const prepare = async () => {
    const cache = await caches.open("transformers-cache");
    if (await cache.match(key)) {
      report("Opening cached Kokoro voice model");
      return { cached: true, transferred: 0 };
    }
    report("Downloading Kokoro voice model", 0, graphBytes, "bytes");
    const response = await fetch(pinned, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok)
      throw Error("Kokoro model download returned HTTP " + response.status);
    let received = 0,
      lastReport = 0;
    const stream = response.body.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength;
          if (
            performance.now() - lastReport >= 180 ||
            received === graphBytes
          ) {
            report(
              "Downloading Kokoro voice model",
              received,
              graphBytes,
              "bytes",
            );
            lastReport = performance.now();
          }
          controller.enqueue(chunk);
        },
        flush() {
          if (received !== graphBytes)
            throw Error("Incomplete voice model download. Resume to retry.");
        },
      }),
    );
    await cache.put(
      key,
      new Response(stream, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(graphBytes),
        },
      }),
    );
    return { cached: false, transferred: received };
  };
  return navigator.locks
    ? navigator.locks.request("toaudio-kokoro-q8-download", prepare)
    : prepare();
}
