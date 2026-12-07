// Kokoro's ONNX runtime chooses up to four threads per isolated worker.
export function computeBudget(
  value,
  device = navigator,
  isolated = globalThis.crossOriginIsolated,
) {
  const percent = [50, 75, 100].includes(Number(value)) ? Number(value) : 100;
  const cores = Math.max(1, Math.floor(device.hardwareConcurrency || 1));
  const threads = isolated
    ? Math.max(1, Math.floor((cores * percent) / 100))
    : 1;
  const perWorker = isolated ? Math.min(4, Math.ceil(cores / 2)) : 1;
  const memory = device.deviceMemory || 0;
  // Each additional narrator holds a separate model and working buffers.
  const memoryCap = memory >= 16 ? 6 : memory >= 8 ? 4 : 1;
  return {
    percent,
    cores,
    threads,
    workers: isolated
      ? Math.max(1, Math.min(memoryCap, Math.floor(threads / perWorker)))
      : 1,
  };
}

export async function withThreadFallback(threads, load) {
  for (;;) {
    try {
      return await load(threads);
    } catch (error) {
      const resourceFailure = /memory|allocat|pthread|thread pool|worker.{0,30}(start|creat)|(?:start|creat).{0,30}worker|SharedArrayBuffer/i.test(error.message);
      if (threads === 1 || error.name === "AbortError" || !resourceFailure)
        throw error;
      threads = Math.max(1, Math.floor(threads / 2));
    }
  }
}
