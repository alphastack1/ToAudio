import { assets, localAssets } from "./resources.mjs";
let core;
async function getCore() {
  if (core) return core;
  await localAssets();
  const { default: create } = await import(assets.ffmpeg);
  core = await create({
    mainScriptUrlOrBlob:
      assets.ffmpeg +
      "#" +
      btoa(JSON.stringify({ wasmURL: assets.ffmpegWasm })),
  });
  return core;
}
self.onmessage = async ({ data }) => {
  const files = [];
  try {
    const ff = await getCore();
    function write(name, bytes) {
      ff.FS.writeFile(name, bytes);
      files.push(name);
    }
    function run(args, out) {
      files.push(out);
      ff.reset();
      const code = ff.exec("-hide_banner", "-loglevel", "error", ...args);
      if (code !== 0) throw Error("Audio export failed (" + code + ").");
      return ff.FS.readFile(out);
    }
    let value;
    if (data.kind === "convert") {
      write("old.m4b", new Uint8Array(await data.blob.arrayBuffer()));
      const bytes = run(
        [
          "-i",
          "old.m4b",
          "-map",
          "0:a:0",
          "-map_metadata",
          "0",
          "-map_chapters",
          "0",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "96k",
          "book.mp3",
        ],
        "book.mp3",
      );
      value = new Blob([bytes], { type: "audio/mpeg" });
    } else if (data.kind === "chapter") {
      write("chapter.wav", new Uint8Array(await data.wav.arrayBuffer()));
      const bytes = run(
        [
          "-i",
          "chapter.wav",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "96k",
          "chapter.mp3",
        ],
        "chapter.mp3",
      );
      value = new Blob([bytes], { type: "audio/mpeg" });
    } else {
      const esc = (s) =>
        s.replace(/[\\=;#]/g, (c) => "\\" + c).replace(/[\r\n]/g, " ");
      let cursor = 0;
      const meta = [";FFMETADATA1", "title=" + esc(data.title)],
        list = [];
      for (const [i, c] of data.chapters.entries()) {
        const name = "c" + i + ".mp3";
        write(name, new Uint8Array(await c.blob.arrayBuffer()));
        list.push("file '" + name + "'");
        meta.push(
          "[CHAPTER]",
          "TIMEBASE=1/24000",
          "START=" + cursor,
          "END=" + (cursor + c.frames),
          "title=" + esc(c.title),
        );
        cursor += c.frames;
      }
      write("chapters.txt", new TextEncoder().encode(list.join("\n") + "\n"));
      write("meta.txt", new TextEncoder().encode(meta.join("\n") + "\n"));
      const bytes = run(
        [
          "-f",
          "concat",
          "-safe",
          "1",
          "-i",
          "chapters.txt",
          "-f",
          "ffmetadata",
          "-i",
          "meta.txt",
          "-map",
          "0:a",
          "-map_metadata",
          "1",
          "-map_chapters",
          "1",
          "-c:a",
          "copy",
          "-id3v2_version",
          "3",
          "book.mp3",
        ],
        "book.mp3",
      );
      value = new Blob([bytes], { type: "audio/mpeg" });
    }
    self.postMessage({ value });
  } catch (e) {
    self.postMessage({ error: e.message });
  } finally {
    for (const f of files)
      try {
        core.FS.unlink(f);
      } catch {}
  }
};
