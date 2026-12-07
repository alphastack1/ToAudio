import { narrate, releaseSpeech } from "./models.mjs";
import { get, keyFor } from "./storage.mjs";
import { pcm, RATE } from "./audio.mjs";

import { computeBudget } from "./compute.mjs";

export const canUseTwoWorkers = (cores, memoryGiB, isolated) =>
  computeBudget(
    50,
    { hardwareConcurrency: cores, deviceMemory: memoryGiB },
    isolated,
  ).workers >= 2;

export function narrationCapacity(target) {
  return {
    limit: computeBudget(target).workers,
    width: 1,
    bestWidth: 1,
    bestRate: 0,
    slowBatches: 0,
    singles: 0,
    seconds: 0,
    audio: 0,
  };
}

export async function* renderPassages(
  segments,
  settings,
  report,
  onNarrating,
  check,
  capacity,
  storeClip,
) {
  async function lookup(seg) {
    const speed = Number((settings.speed * seg.tempo).toFixed(3));
    const key = await keyFor([
      "kokoro-q8-wasm-v2",
      settings.voice,
      speed,
      seg.text,
    ]);
    return { seg, speed, key, data: await get("clips", key) };
  }
  async function generate(item, slot, pair) {
    check();
    const feedback = Object.assign((...args) => report(...args), {
      graph: report.graph,
      metric: pair ? undefined : report.metric,
    });
    let started;
    const samples = await narrate(
      item.seg.text,
      settings.voice,
      item.speed,
      feedback,
      (device) => {
        started = performance.now();
        onNarrating(pair ? pair + " CPU workers" : device);
      },
      slot,
    );
    item.data = pcm(samples);
    await storeClip(item.key, item.data);
    if (!pair && started) {
      const elapsed = (performance.now() - started) / 1000;
      if (elapsed > 0) {
        capacity.seconds += elapsed;
        capacity.audio += item.data.length / RATE;
        capacity.singles++;
      }
    }
  }
  for (let i = 0; i < segments.length;) {
    check();
    const batch = [];
    for (let n = 0; n < capacity.width && i < segments.length; n++)
      batch.push(await lookup(segments[i++]));
    const missing = new Map();
    for (const item of batch)
      if (!item.data && !missing.has(item.key)) missing.set(item.key, item);
    const tasks = [...missing.values()],
      count = tasks.length;
    if (count === 1) {
      await generate(tasks[0], 0, 0);
      if (capacity.width === 1 && capacity.singles >= 2 && capacity.limit > 1) {
        capacity.bestRate = capacity.audio / capacity.seconds;
        capacity.width = 2;
      }
    } else if (count > 1) {
      const start = performance.now();
      let tick = start,
        lag = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        if (document.visibilityState === "visible")
          lag = Math.max(lag, now - tick - 250);
        tick = now;
      }, 250);
      let outcomes;
      try {
        outcomes = await Promise.allSettled(
          tasks.map((item, slot) => generate(item, slot, count)),
        );
      } finally {
        clearInterval(timer);
      }
      check();
      if (outcomes.some((o) => o.status === "rejected")) {
        capacity.width = capacity.limit = 1;
        for (let slot = 1; slot < count; slot++) releaseSpeech(slot);
        for (const [idx, outcome] of outcomes.entries())
          if (outcome.status === "rejected") await generate(tasks[idx], 0, 0);
      } else {
        const audio = tasks.reduce(
          (sum, item) => sum + item.data.length / RATE,
          0,
        );
        const rate = audio / ((performance.now() - start) / 1000);
        capacity.lastPairRate = rate;
        report.metric?.(
          "Kokoro · " +
            count +
            " CPU workers · " +
            rate.toFixed(2) +
            "× real time",
        );
        if (count === capacity.width) {
          // A new worker loads its own model. Give a slow cold batch a
          // second measurement before reducing the user's worker budget.
          const threshold = count > capacity.bestWidth ? 1.04 : 0.88;
          const slower = rate < capacity.bestRate * threshold;
          capacity.slowBatches = slower ? capacity.slowBatches + 1 : 0;
          if (lag >= 350 || capacity.slowBatches >= 2) {
            const keep =
              lag >= 350 ? 1 : Math.min(capacity.bestWidth, count - 1);
            for (let slot = keep; slot < count; slot++) releaseSpeech(slot);
            capacity.width = capacity.limit = keep;
            capacity.bestWidth = keep;
            capacity.bestRate = 0;
            capacity.slowBatches = 0;
          } else if (!slower) {
            capacity.bestWidth = count;
            capacity.bestRate = rate;
            capacity.width = Math.min(capacity.limit, count + 1);
          }
        }
      }
    }
    for (const item of batch)
      if (!item.data) item.data = missing.get(item.key).data;
    for (const item of batch) {
      check();
      yield item;
    }
  }
}
