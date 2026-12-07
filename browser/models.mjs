import { computeBudget, withThreadFallback } from "./compute.mjs";
import { assets, cachedFile, loadScript } from "./resources.mjs";
let inferenceReport;
const failedModels = new WeakSet();
let visionHasImages = false;
let vision = null,
  ocr = null;
export async function visualModel(
  report,
  includeImages = true,
  cpuBudget,
) {
  inferenceReport = report;
  if (vision && (!includeImages || visionHasImages)) return vision;
  if (vision) await releaseVision();
  releaseSpeech();
  report(
    includeImages
      ? "Opening Bonsai visual reader"
      : "Opening Bonsai text reader",
  );
  const { Wllama } = await import(assets.llama);
  const files = [];
  for (const url of includeImages
    ? [assets.language, assets.projector]
    : [assets.language])
    files.push(await cachedFile(url, report));
  const budget = computeBudget(cpuBudget);
  const model = await withThreadFallback(budget.threads, async (threads) => {
    const model = new Wllama({ default: assets.llamaWasm });
    model.setCompat?.({ wasm: assets.llamaCompat });
    const action = threads === budget.threads ? "Loading Bonsai" : "Retrying Bonsai";
    report(action + " · " + threads + " CPU thread" + (threads === 1 ? "" : "s"));
    try {
      await model.loadModel(files, {
        n_ctx: 3072,
        n_batch: 256,
        n_threads: threads,
        n_gpu_layers: 0,
        mmproj_offload: false,
        n_parallel: 1,
      });
      return model;
    } catch (error) {
      try { await model.exit(); } catch {}
      throw error;
    }
  });
  visionHasImages = includeImages;
  vision = model;
  const actualThreads = model.getNumThreads();
  report("Bonsai ready · " + actualThreads + " CPU thread" + (actualThreads === 1 ? "" : "s"));
  return model;
}
// Defer the optional image projector until a visual question survives OCR.
export function bonsaiReader(report, cpuBudget) {
  return {
    async createChatCompletion(options) {
      const withImage = options.messages.some(
        (m) =>
          Array.isArray(m.content) &&
          m.content.some((part) => part.type === "image"),
      );
      const model = await visualModel(report, withImage, cpuBudget);
      return model.createChatCompletion(options);
    },
  };
}
export async function ask(model, instruction, image, maxTokens) {
  const content = image
    ? [
        { type: "image", data: await image.arrayBuffer() },
        { type: "text", text: instruction },
      ]
    : instruction;
  if (failedModels.has(model)) return null;
  const started = performance.now();
  let text = "",
    lastRate = 0,
    lastUpdate = 0;
  try {
    await model.createChatCompletion({
      messages: [{ role: "user", content }],
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: "json_object" },
      max_tokens: maxTokens ?? (image ? 100 : 88),
      stream: true,
      timings_per_token: true,
      stream_options: { include_usage: true },
      onData(chunk) {
        text += chunk.choices?.[0]?.delta?.content || "";
        const now = performance.now();
        const rate = chunk.timings?.predicted_per_second;
        if (Number.isFinite(rate) && rate > 0) lastRate = rate;
        if (!lastRate && chunk.usage?.completion_tokens)
          lastRate =
            (chunk.usage.completion_tokens * 1000) / Math.max(1, now - started);
        if (lastRate && now - lastUpdate >= 800) {
          const threads = vision?.getNumThreads();
          inferenceReport?.metric?.(
            "Bonsai · " +
              (threads ? threads + " CPU thread" + (threads === 1 ? "" : "s") + " · " : "") +
              lastRate.toFixed(1) +
              " tok/s" +
              (rate ? "" : " including prompt"),
          );
          lastUpdate = now;
        }
      },
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    failedModels.add(model);
    inferenceReport?.note?.(
      "Bonsai stopped during a check. Unconfirmed passages keep their source wording and can be reviewed after narration.",
    );
    return null;
  }
  const clean = text
    .split("</think>")
    .pop()
    .replace(/^\s*\x60\x60\x60(?:json)?|\x60\x60\x60\s*$/g, "")
    .trim();
  try {
    return JSON.parse(clean);
  } catch {
    return null;
  }
}
export async function recognize(image, report, withPositions = false) {
  if (!ocr) {
    if (!globalThis.Tesseract) await loadScript(assets.ocr);
    // Tesseract 6 reports a failed language download to errorHandler while
    // leaving its startup promise pending. Let the job finish with a retry.
    ocr = await new Promise((resolve, reject) => {
      globalThis.Tesseract.createWorker("eng", 1, {
        workerPath: assets.ocrWorker,
        corePath: assets.ocrCore,
        langPath: assets.ocrLanguage,
        logger: (e) => report("OCR · " + e.status, e.progress, 1, "fraction"),
        errorHandler: (error) => reject(new Error(
          "English OCR could not start. Check your connection and resume. " + error,
        )),
      }).then(resolve, reject);
    });
  }
  const { data } = await ocr.recognize(
    image,
    {},
    { text: true, blocks: withPositions },
  );
  const text = data.text.trim();
  if (!withPositions) return text;
  const lines = (data.blocks || []).flatMap((b) =>
    (b.paragraphs || []).flatMap((p) => p.lines || []),
  );
  return { text, lines };
}
export async function releaseVision() {
  if (vision) {
    try {
      await vision.exit();
    } catch {
    } finally {
      vision = null;
    }
  }
  if (ocr) {
    await ocr.terminate();
    ocr = null;
  }
}
const speechWorkers = [];
export function releaseSpeech(slot) {
  if (slot === undefined) {
    speechWorkers.forEach((worker) => worker?.terminate());
    speechWorkers.length = 0;
  } else {
    speechWorkers[slot]?.terminate();
    speechWorkers[slot] = null;
  }
}
export async function narrate(
  text,
  voice,
  speed,
  report,
  onNarrating = () => {},
  slot = 0,
) {
  const speechWorker = (speechWorkers[slot] ??= new Worker(
    new URL("./speech-worker.mjs", import.meta.url),
    {
      type: "module",
    },
  ));
  return new Promise((resolve, reject) => {
    speechWorker.onerror = (e) => {
      releaseSpeech(slot);
      reject(Error(e.message || "The local narrator could not start."));
    };
    speechWorker.onmessage = ({ data }) => {
      if (data.graph) {
        report.graph?.(data.graph);
        return;
      }
      if (data.narrating) {
        try {
          onNarrating(data.narrating);
        } catch (error) {
          releaseSpeech(slot);
          reject(error);
        }
        return;
      }
      if (data.rate) {
        report.metric?.(
          "Kokoro · " +
            data.device +
            " · " +
            data.rate.toFixed(2) +
            "× real time",
        );
        return;
      }
      if (data.progress) {
        try {
          report(...data.progress);
        } catch (error) {
          releaseSpeech(slot);
          reject(error);
        }
      } else if (data.error) {
        releaseSpeech(slot);
        reject(Error(data.error));
      } else resolve(data.samples);
    };
    speechWorker.postMessage({ text, voice, speed });
  });
}
