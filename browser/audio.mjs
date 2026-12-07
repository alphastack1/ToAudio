export const RATE = 24000;
export function wave(samples) {
  const length = samples.reduce((sum, a) => sum + a.byteLength, 0);
  if (length > 0xffffffff - 36)
    throw Error("This chapter is too large for WAV.");
  const b = new ArrayBuffer(44),
    v = new DataView(b);
  const ascii = (o, s) =>
    [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  v.setUint32(4, length + 36, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, length, true);
  return new Blob([b, ...samples], { type: "audio/wav" });
}
export function pcm(samples) {
  return Int16Array.from(samples, (s) =>
    Math.round(Math.max(-1, Math.min(1, s)) * 32767),
  );
}
export class Encoder {
  constructor() {
    this.worker = new Worker(new URL("./encoder.mjs", import.meta.url), {
      type: "module",
    });
  }
  call(message) {
    return new Promise((resolve, reject) => {
      this.worker.onmessage = (e) =>
        e.data.error ? reject(Error(e.data.error)) : resolve(e.data.value);
      this.worker.onerror = (e) =>
        reject(Error(e.message || "Could not start the local audio encoder."));
      this.worker.postMessage(message);
    });
  }
  close() {
    this.worker.terminate();
  }
}
