import { editorialVersion } from "./proofread.mjs";
import { brokenSpacing } from "./quality.mjs";
import { makeCover } from "./covers.mjs";
import { embedCover } from "./mp3-cover.mjs";
import { get, writeBook, remove } from "./storage.mjs";
import {
  importSource,
  proofreadSaved,
  repairSavedPDF,
  layoutVersion,
} from "./read.mjs";
import { block, score } from "./pacing.mjs";
import { releaseSpeech } from "./models.mjs";
import { narrationCapacity, renderPassages } from "./narration.mjs";
import { wave, RATE, Encoder } from "./audio.mjs";
const running = new Map();
let queue = Promise.resolve();
export function pause(id) {
  const c = running.get(id);
  if (c) c.paused = true;
}
export async function create(source, settings) {
  const id = crypto.randomUUID();
  const title = typeof source === "string" ? source : source.name;
  await writeBook(
    id,
    [
      ["sources", id, source],
      [
        "jobs",
        id,
        {
          id,
          title,
          settings,
          status: "ready",
          stage: "Queued",
          created: Date.now(),
          warnings: [],
        },
      ],
    ],
    true,
  );
  return id;
}
export function start(id, changed) {
  if (running.has(id)) return;
  const control = { paused: false };
  running.set(id, control);
  const execute = async () => {
    const work = async (lock) => {
      if (!lock) {
        running.delete(id);
        return;
      }
      const job = await get("jobs", id);
      if (!job) {
        running.delete(id);
        return;
      }
      const persist = (store, key, value) =>
        writeBook(id, [[store, key, value]]);
      let encoder;
      async function save(fields) {
        Object.assign(job, fields);
        await persist("jobs", id, job);
        changed({ ...job });
      }
      function check() {
        if (control.paused) throw new DOMException("Paused", "AbortError");
      }
      let lastProgress = 0;
      const stageTimes = {};
      let phase = "Preparing",
        since = performance.now();
      function markPhase(next) {
        if (phase === next) return;
        const now = performance.now();
        stageTimes[phase] = (stageTimes[phase] || 0) + now - since;
        phase = next;
        since = now;
      }
      function progress(stage, done = 0, total = 0, unit = "items") {
        check();
        const phaseName = /OCR|Reading image/i.test(stage)
          ? "OCR"
          : /Bonsai|Directing|Checking rendered/i.test(stage)
            ? "Bonsai"
            : /Narrating chapter/.test(stage)
              ? "Narration"
              : /Encod|Writing chapter|Writing MP3/.test(stage)
                ? "Export"
                : /Download|cached|Opening Kokoro/.test(stage)
                  ? "Model setup"
                  : "Reading";
        markPhase(phaseName);
        if (phaseName !== "Bonsai" && phaseName !== "Narration")
          job.metric = "";
        const now = performance.now();
        if (job.stage === stage && done !== total && now - lastProgress < 150)
          return;
        lastProgress = now;
        Object.assign(job, { stage, done, total, unit });
        changed({ ...job });
      }
      progress.graph = (info) => {
        if (!job.graph || !info.cached)
          job.graph = info.cached
            ? "Kokoro reused from browser storage · 0 model bytes downloaded"
            : "Kokoro downloaded · " +
              (info.transferred / 1000000).toFixed(1) +
              " MB";
        changed({ ...job });
      };
      progress.metric = (value) => {
        job.metric = value;
        changed({ ...job });
      };
      try {
        await save({
          status: "working",
          stage: "Reading source",
          graph: "",
          metric: "",
          error: "",
          done: 0,
          total: 0,
        });
        let doc = await get("scripts", id);
        if (
          !doc ||
          (job.settings.ai && (doc.qualityVersion || 0) < editorialVersion)
        ) {
          const original = await get("sources", id);
          const edited = doc?.chapters.some((ch) =>
            ch.blocks.some((b) => b.reviewed),
          );
          if (doc && job.preview) {
            await remove("outputs", id + "/preview");
            await save({ preview: false });
          }
          doc = edited
            ? await proofreadSaved(doc, original, job.settings, progress)
            : await importSource(original, job.settings, progress);
          await persist("scripts", id, doc);
        }
        if ((doc.layoutVersion || 0) < layoutVersion) {
          await repairSavedPDF(
            doc,
            await get("sources", id),
            job.settings,
            progress,
          );
          doc.layoutVersion = layoutVersion;
          await persist("scripts", id, doc);
        }
        for (const ch of doc.chapters) {
          if (
            brokenSpacing(ch.title) &&
            !ch.blocks.some((b) => b.chapterHeading)
          ) {
            ch.blocks.unshift({
              ...block(ch.title, "heading", "Chapter title"),
              chapterHeading: true,
              review: "Check word spacing in the chapter title.",
            });
            await persist("scripts", id, doc);
          }
        }
        if (!doc.qualityVersion) {
          for (const ch of doc.chapters)
            for (const b of ch.blocks)
              if (brokenSpacing(b.text) && !b.reviewed)
                b.review = "Check word spacing against the source.";
          await persist("scripts", id, doc);
        }
        await save({
          qualityVersion: doc.qualityVersion || 0,
          title: doc.title,
          warnings: doc.warnings,
          audit: doc.audit || [],
          script: true,
        });
        const flagged = doc.chapters
          .flatMap((c) => c.blocks)
          .filter((b) => b.review);
        await save({ reviewCount: flagged.length, layoutVersion });
        const chapters = doc.chapters.map((ch) => ({
          title: ch.title,
          segments: score(ch),
        }));
        const total = chapters.reduce((n, c) => n + c.segments.length, 0);
        let done = 0;
        const exports = [];
        const capacity = narrationCapacity(job.settings.cpuBudget);
        for (const [index, ch] of chapters.entries()) {
          const audio = [];
          let frames = 0;
          const stage =
            "Narrating chapter " + (index + 1) + " of " + chapters.length;
          const onNarrating = (device) => {
            progress(stage, done, total, "passages");
            if (!job.metric?.startsWith("Kokoro · " + device))
              progress.metric("Kokoro · " + device);
          };
          progress(stage, done, total, "passages");
          for await (const { seg, data } of renderPassages(
            ch.segments,
            job.settings,
            progress,
            onNarrating,
            check,
            capacity,
            (key, data) => persist("clips", key, data),
          )) {
            audio.push(data, new Int16Array(Math.round(RATE * seg.pause)));
            frames += data.length + audio.at(-1).length;
            done++;
            if (!job.preview && done === Math.min(2, total)) {
              await persist("outputs", id + "/preview", wave(audio));
              await save({ preview: true });
            }
            await save({
              stage:
                "Narrating chapter " + (index + 1) + " of " + chapters.length,
              done,
              total,
              unit: "passages",
            });
          }
          check();
          progress(
            "Encoding chapter " + (index + 1) + " of " + chapters.length,
            index,
            chapters.length,
            "chapters",
          );
          encoder ??= new Encoder();
          const blob = await encoder.call({
            kind: "chapter",
            wav: wave(audio),
          });
          exports.push({ title: ch.title, frames, blob });
        }
        check();
        progress("Writing MP3");
        const book = await encoder.call({
          kind: "book",
          title: doc.title,
          chapters: exports,
        });
        await saveCoveredMP3(job, book, doc);
        markPhase("Done");
        await save({
          status: "done",
          stage: "Ready to listen",
          format: "mp3",
          seconds: exports.reduce((sum, c) => sum + c.frames / RATE, 0),
          chapterCount: chapters.length,
          stageTimes,
          pairRate: capacity.lastPairRate || 0,
          graph:
            job.graph || "Reused saved narration · 0 model bytes downloaded",
          metric: "",
          done: total,
          total,
          unit: "passages",
        });
      } catch (e) {
        if (!(await get("jobs", id))) return;
        await save({
          status: e.name === "AbortError" ? "paused" : "error",
          stage: e.name === "AbortError" ? "Paused" : "Needs attention",
          error: e.name === "AbortError" ? "" : e.message,
        });
      } finally {
        releaseSpeech();
        encoder?.close();
        running.delete(id);
      }
    };
    if (navigator.locks)
      await navigator.locks.request(
        "folio-job-" + id,
        { ifAvailable: true },
        (lock) =>
          lock
            ? navigator.locks.request("toaudio-device", () => work(lock))
            : work(null),
      );
    else await work(true);
  };
  queue = queue.then(execute, execute).catch((error) => {
    running.delete(id);
    if (error.name !== "AbortError") throw error;
  });
}
export async function saveCoveredMP3(job, mp3, doc) {
  const id = job.id;
  const cover =
    (await get("outputs", id + "/cover")) ||
    (await makeCover(
      await get("sources", id),
      doc || job,
      job.settings.onlineCover,
    ));
  const tagged = await embedCover(mp3, cover);
  await writeBook(id, [
    ["outputs", id + "/book", tagged],
    ["outputs", id + "/cover", cover],
  ]);
  return { mp3: tagged, cover };
}

export async function edit(job, doc, textChanged = true) {
  const persist = (store, key, value) =>
    writeBook(job.id, [[store, key, value]]);
  if (running.has(job.id)) throw Error("Pause the job before editing.");
  await persist("scripts", job.id, doc);
  const flagged = doc.chapters
    .flatMap((c) => c.blocks)
    .filter((b) => b.review).length;
  if (!textChanged && job.status === "done") {
    await persist("jobs", job.id, { ...job, reviewCount: flagged });
    return;
  }
  await remove("outputs", job.id + "/book");
  await remove("outputs", job.id + "/preview");
  await persist("jobs", job.id, {
    ...job,
    status: "paused",
    reviewCount: flagged,
    stage: "Edited · ready to narrate",
    preview: false,
    error: "",
  });
}
