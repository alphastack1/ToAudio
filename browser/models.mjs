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
      const step = report.currentStep?.();
      const model = await visualModel(report, withImage, cpuBudget);
      if (step) report(...step);
      else report(withImage ? "Bonsai checking the page image" : "Bonsai checking the text");
      const threads = model.getNumThreads();
      const started = performance.now();
      let received = false, rate = 0, estimated = false;
      function update() {
        const seconds = Math.floor((performance.now() - started) / 1000);
        const activity = received ? "Generating response" : "Processing prompt";
        report.metric?.([
          "Bonsai", threads + " CPU thread" + (threads === 1 ? "" : "s"),
          activity, seconds + "s elapsed",
          rate ? rate.toFixed(1) + " tok/s" + (estimated ? " including prompt" : "") : "",
        ].filter(Boolean).join(" · "));
      }
      update();
      const timer = setInterval(update, 1000);
      try {
        return await model.createChatCompletion({
          ...options,
          onData(chunk) {
            const delta = chunk.choices?.[0]?.delta;
            const tokens = chunk.usage?.completion_tokens;
            if (delta?.content || delta?.reasoning_content || tokens > 0) {
              const first = !received;
              received = true;
              const speed = chunk.timings?.predicted_per_second;
              if (Number.isFinite(speed) && speed > 0) {
                rate = speed;
                estimated = false;
              } else if ((!rate || estimated) && tokens > 0) {
                rate = tokens * 1000 / Math.max(1, performance.now() - started);
                estimated = true;
              }
              if (first) update();
            }
            options.onData?.(chunk);
          },
        });
      } finally {
        clearInterval(timer);
        report.metric?.("");
      }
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
  let text = "";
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
