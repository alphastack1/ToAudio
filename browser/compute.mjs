// Kokoro's ONNX runtime chooses up to four threads per isolated worker.
export function computeBudget(
  value,
  device = navigator,
  isolated = globalThis.crossOriginIsolated,
) {
  const percent = [50, 75, 100].includes(Number(value)) ? Number(value) : 50;
  const cores = Math.max(1, Math.floor(device.hardwareConcurrency || 1));
  const threads = isolated
    ? Math.max(1, Math.floor((cores * percent) / 100))
    : 1;
  const perWorker = isolated ? Math.min(4, Math.ceil(cores / 2)) : 1;
  const memory = device.deviceMemory || 0;
  const memoryCap = memory >= 16 ? 4 : memory >= 8 ? 3 : 1;
  return {
    percent,
    threads,
    workers: isolated
      ? Math.max(1, Math.min(memoryCap, Math.floor(threads / perWorker)))
      : 1,
  };
}
