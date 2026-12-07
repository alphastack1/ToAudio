import { assets, localAssets } from "./resources.mjs";
import { prepareSpeechGraph, speechModel } from "./speech-assets.mjs";
let tts;
const threads = globalThis.crossOriginIsolated
  ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 1) / 2))
  : 1;
const initialized = localAssets();
async function synthesize(text, voice, speed, report) {
  if (!tts) {
    const graph = await prepareSpeechGraph(report);
    self.postMessage({ graph });
    const { KokoroTTS } = await import(assets.kokoro);
    // The Q8 WebGPU path can return valid-looking samples with unintelligible
    // speech. This graph's WASM output was verified against the source text.
    report("Opening Kokoro on CPU");
    tts = await KokoroTTS.from_pretrained(speechModel, {
      dtype: "q8",
      device: "wasm",
    });
  }
  const device =
    "CPU · up to " + threads + " thread" + (threads === 1 ? "" : "s");
  self.postMessage({ narrating: device });
  const started = performance.now();
  const audio = await tts.generate(text, { voice, speed });
  if (audio.sampling_rate !== 24000 || !audio.audio?.length)
    throw Error("Kokoro returned no usable audio.");
  self.postMessage({
    device,
    rate:
      audio.audio.length /
      audio.sampling_rate /
      ((performance.now() - started) / 1000),
  });
  return audio.audio;
}

self.onmessage = async ({ data }) => {
  try {
    await initialized;
    const progress = (...args) => self.postMessage({ progress: args });
    const samples = await synthesize(
      data.text,
      data.voice,
      data.speed,
      progress,
    );
    self.postMessage({ samples }, [samples.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
