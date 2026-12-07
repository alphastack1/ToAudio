import { Encoder } from "./audio.mjs";
import { editorialVersion } from "./proofread.mjs";
import { computeBudget } from "./compute.mjs";
import { hasSpeechGraph } from "./speech-assets.mjs";
import { localAssets, assets } from "./resources.mjs";
import { list, get, writeBook, deleteBooks } from "./storage.mjs";
import { create, start, pause, edit, saveCoveredMP3 } from "./jobs.mjs";
const $ = (id) => document.getElementById(id);
const el = (tag, text) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  return n;
};
const rejected = (e) => {
  $("error").textContent = e.message || String(e);
};
const action = (text, fn) => {
  const b = el("button", text);
  b.type = "button";
  b.onclick = () => Promise.resolve(fn()).catch(rejected);
  return b;
};
const urls = new Map();
let source = null,
  mode = "file",
  reading = null,
  script = null;
const rows = new Map();
const removed = new Set();
const events =
  typeof BroadcastChannel === "function"
    ? new BroadcastChannel("toaudio-shelf")
    : null;
let pendingDelete = [];
function updateShelf() {
  $("count").textContent = String(rows.size).padStart(2, "0");
  $("delete-all").disabled = !rows.size;
  if (!rows.size && !$("library").querySelector(".empty"))
    $("library").append($("empty").content.cloneNode(true));
}
function forget(ids) {
  for (const id of ids) {
    removed.add(id);
    pause(id);
    if (reading?.id === id) {
      $("reader").close();
      reading = null;
      script = null;
    }
    rows.get(id)?.remove();
    rows.delete(id);
    for (const suffix of ["/book", "/preview", "/cover"]) {
      const key = id + suffix;
      if (urls.has(key)) {
        URL.revokeObjectURL(urls.get(key));
        urls.delete(key);
      }
    }
  }
  updateShelf();
}
events?.addEventListener("message", ({ data }) => {
  if (Array.isArray(data?.deleted)) forget(data.deleted);
  else if (data?.job) show(data.job);
  else if (data?.pause) pause(data.pause);
});
function confirmRemove(ids, title, all = false) {
  pendingDelete = ids;
  $("delete-title").textContent = all
    ? "Delete all " +
      ids.length +
      " audiobook" +
      (ids.length === 1 ? "" : "s") +
      "?"
    : "Delete “" + title + "”?";
  $("confirm-delete").textContent = all ? "Delete all" : "Delete";
  const dialog = $("delete-dialog");
  dialog.returnValue = "cancel";
  dialog.showModal();
}
$("delete-all").onclick = () => confirmRemove([...rows.keys()], "", true);
$("delete-dialog").onclick = (e) => {
  if (e.target === $("delete-dialog")) {
    const r = e.target.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      e.target.close("cancel");
  }
};
$("delete-dialog").onclose = async () => {
  const ids = pendingDelete;
  pendingDelete = [];
  if ($("delete-dialog").returnValue !== "delete" || !ids.length) return;
  try {
    await deleteBooks(ids);
    forget(ids);
    events?.postMessage({ deleted: ids });
  } catch (e) {
    rejected(e);
  }
};
function showCover(job, cover) {
  const header = rows.get(job.id)?.querySelector(".book-heading");
  if (!header || !cover || header.querySelector("img")) return;
  const key = job.id + "/cover";
  const img = el("img");
  img.alt = "";
  img.className = "cover-thumb";
  if (!urls.has(key)) urls.set(key, URL.createObjectURL(cover));
  img.src = urls.get(key);
  header.prepend(img);
}
const show = (job) => {
  if (removed.has(job.id)) return;
  let card = rows.get(job.id);
  if (!card) {
    $("library").querySelector(".empty")?.remove();
    card = el("article");
    card.className = "book";
    const header = el("div");
    header.className = "book-heading";
    const del = action("Delete", () =>
      confirmRemove([job.id], header.querySelector("h3").textContent),
    );
    del.className = "delete-book";
    header.append(el("h3"), del);
    card.append(header, el("p"), el("progress"), el("small"), el("div"));
    card.lastChild.className = "actions";
    rows.set(job.id, card);
    $("library").prepend(card);
    updateShelf();
  }
  const [title, stage, meter, detail, actions] = card.children;
  title.querySelector("h3").textContent = job.title;
  title
    .querySelector("button")
    .setAttribute("aria-label", "Delete " + job.title);
  const stageLabel = /^Downloading (?:onnx\/)?model_quantized\.onnx\b/i.test(
    job.stage,
  )
    ? "Preparing Kokoro voice model"
    : job.stage;
  stage.textContent = job.error ? stageLabel + " · " + job.error : stageLabel;
  meter.hidden = !["ready", "working"].includes(job.status);
  meter.max = job.total || 1;
  if (job.total) meter.value = job.done || 0;
  else meter.removeAttribute("value");
  detail.textContent = job.total
    ? job.unit === "bytes"
      ? Math.round(job.done / 1048576) +
        " / " +
        Math.round(job.total / 1048576) +
        " MiB"
      : job.unit === "fraction"
        ? Math.round((100 * job.done) / job.total) + "%"
        : job.done + " / " + job.total + " " + (job.unit || "items")
    : "";
  if (
    (job.unit === "passages" || /^Narrating chapter/i.test(job.stage)) &&
    job.total
  )
    detail.textContent = job.done + " of " + job.total + " passages ready";
  if (job.status === "done")
    detail.textContent = job.seconds
      ? formatTime(job.seconds) +
        " audio · " +
        job.chapterCount +
        " chapter" +
        (job.chapterCount === 1 ? "" : "s")
      : "";
  if (
    job.status === "working" &&
    job.graph &&
    job.unit === "passages" &&
    !job.metric
  )
    detail.textContent += " · " + job.graph;
  if (job.metric && job.status === "working")
    detail.textContent = [detail.textContent, job.metric]
      .filter(Boolean)
      .join(" · ");
  let warning = card.querySelector(".warnings");
  if (!warning) {
    warning = el("small");
    warning.className = "warnings";
    card.append(warning);
  }
  const aiIssue = job.warnings?.find((w) =>
    w.startsWith("Bonsai is unavailable"),
  );
  warning.textContent = aiIssue
    ? "Bonsai checks skipped. Open Narration text for details."
    : "";
  if (job.graph?.startsWith("Kokoro") && $("voice-assets"))
    $("voice-assets").textContent = "Voice model saved in this browser.";
  if (job.script && !card.dataset.checkedAssets) {
    card.dataset.checkedAssets = "1";
    updateModelNotice();
  }
  const signature = [job.status, job.script, job.preview, job.reviewCount].join(
    "/",
  );
  if (actions.dataset.signature === signature) return;
  actions.dataset.signature = signature;
  actions.replaceChildren();
  if (job.status === "working" || job.status === "ready")
    actions.append(action("Pause", () => {
      pause(job.id);
      events?.postMessage({ pause: job.id });
    }));
  else if (job.status !== "done")
    actions.append(
      action(job.stage.startsWith("Edited") ? "Regenerate MP3" : "Resume", () =>
        narrateAndDownload(job.id),
      ),
    );
  if (
    job.script &&
    (job.reviewCount || job.status === "review") &&
    job.status !== "working"
  ) {
    const count = job.reviewCount || Number(job.stage.match(/\d+/)?.[0]) || 0;
    const label = count
      ? "Review " + count + " flagged passage" + (count === 1 ? "" : "s")
      : "Review flagged passages";
    actions.append(action(label, () => openScript(job, true)));
  }
  if (job.script)
    actions.append(
      action("Narration text", () => openScript(job)),
      action("Save text", async () => {
        const d = await get("scripts", job.id);
        download(
          new Blob(
            [
              d.chapters
                .map((c) =>
                  [
                    ...(c.blocks[0]?.chapterHeading ? [] : [c.title]),
                    ...c.blocks.map((b) => b.text),
                  ].join("\n\n"),
                )
                .join("\n\n"),
            ],
            { type: "text/plain" },
          ),
          d.title + ".txt",
        );
      }),
    );
  if (
    job.script &&
    (job.qualityVersion || 0) < editorialVersion &&
    !["working", "ready"].includes(job.status)
  ) {
    actions.append(
      action("Rebuild with Bonsai", async () => {
        const original = await get("sources", job.id);
        if (!original) throw Error("Choose the original document again.");
        const id = await create(original, {
          ...job.settings,
          ai: true,
          cpuBudget: Number($("cpu-budget").value),
        });
        await startCreatedBook(id);
      }),
    );
  }
  if (job.stageTimes && job.status === "done") {
    const details = el("details");
    details.append(el("summary", "Processing time"));
    details.append(
      el(
        "small",
        Object.entries(job.stageTimes)
          .filter(([, ms]) => ms >= 100)
          .map(([stage, ms]) => stage + " " + (ms / 1000).toFixed(1) + "s")
          .join(" · "),
      ),
    );
    if (job.graph) details.append(el("small", job.graph));
    actions.append(details);
  }
  if (job.status === "done" || job.preview) {
    const key = job.id + (job.status === "done" ? "/book" : "/preview");
    get("outputs", key).then((blob) => {
      if (
        removed.has(job.id) ||
        !blob ||
        actions.dataset.signature !== signature
      )
        return;
      if (!urls.has(key)) urls.set(key, URL.createObjectURL(blob));
      const a = el("audio");
      a.controls = true;
      a.preload = "none";
      a.src = urls.get(key);
      const label =
        job.status === "done"
          ? "Finished audiobook"
          : "Audio preview · opening passages";
      const player = el("div");
      player.className = "player";
      a.setAttribute("aria-label", label);
      player.append(el("small", label), a);
      actions.append(player);
      if (job.status === "done") {
        get("outputs", job.id + "/cover")
          .then((cover) => showCover(job, cover))
          .catch(rejected);
        const button = action("Download MP3", async () => {
          button.disabled = true;
          button.textContent = "Preparing MP3…";
          let encoder;
          try {
            let mp3 = await get("outputs", key);
            if (!mp3) return;
            if (mp3.type !== "audio/mpeg") {
              encoder = new Encoder();
              mp3 = await encoder.call({ kind: "convert", blob: mp3 });
            }
            if (!(await get("outputs", job.id + "/cover"))) {
              const tagged = await saveCoveredMP3(
                job,
                mp3,
                await get("scripts", job.id),
              );
              mp3 = tagged.mp3;
              showCover(job, tagged.cover);
            }
            if (!removed.has(job.id)) download(mp3, job.title + ".mp3");
          } finally {
            encoder?.close();
            button.textContent = "Download MP3";
            button.disabled = false;
          }
        });
        button.className = "download-mp3";
        actions.prepend(button);
      }
    });
  }
};
function formatTime(seconds) {
  const n = Math.round(seconds);
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = el("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function jobChanged(job) {
  show(job);
  events?.postMessage({ job });
}
async function startCreatedBook(id) {
  const job = await get("jobs", id);
  if (job) {
    jobChanged(job);
    narrateAndDownload(id);
  }
}
function narrateAndDownload(id) {
  let delivered = false;
  start(id, (job) => {
    jobChanged(job);
    if (job.status === "done" && !delivered) {
      delivered = true;
      get("outputs", id + "/book")
        .then((blob) => {
          if (blob?.type === "audio/mpeg") download(blob, job.title + ".mp3");
        })
        .catch(rejected);
    }
  })?.catch(rejected);
}
async function refresh(live) {
  if (live) {
    show(live);
    return;
  }
  const items = await list();
  for (const id of rows.keys())
    if (!items.some((j) => j.id === id)) forget([id]);
  for (const job of items.sort((a, b) => a.created - b.created)) show(job);
  updateShelf();
}
let flagsOnly = false;
async function openScript(job, onlyFlags = false) {
  flagsOnly = onlyFlags;
  $("reader-title").textContent = onlyFlags
    ? "Review flagged passages"
    : "Narration text";
  $("reader").classList.toggle("flags-only", onlyFlags);
  reading = await get("jobs", job.id);
  script = await get("scripts", job.id);
  $("chapter").replaceChildren(
    ...script.chapters.map((c, i) => new Option(c.title, String(i))),
  );
  const flaggedChapter = script.chapters.findIndex((ch) =>
    ch.blocks.some((b) => b.review),
  );
  if (flaggedChapter >= 0) $("chapter").value = String(flaggedChapter);
  const checked = script.audit || [];
  $("review").textContent = [
    checked.length
      ? checked.filter((x) => x.ok).length +
        " of " +
        checked.length +
        " sampled pages matched the printed text."
      : "",
    ...(script.pdfStats
      ? [
          script.pdfStats.ocr +
            " of " +
            script.pdfStats.pages +
            " pages needed OCR for extraction.",
        ]
      : []),
    ...(script.proofread
      ? [
          script.proofread.checked +
            " of " +
            script.proofread.total +
            " passages proofread before narration.",
        ]
      : []),
    ...script.warnings,
  ]
    .filter(Boolean)
    .join(" ");
  $("editorial-changes")?.remove();
  const changes = [
    ...(script.layoutEdits || []),
    ...(script.proofread?.changes || []),
  ];
  if (!flagsOnly && changes.length) {
    const details = el("details");
    details.id = "editorial-changes";
    details.append(el("summary", "Transcript edits (" + changes.length + ")"));
    for (const entry of changes) {
      const row = el("section");
      row.append(
        el("small", entry.source + " · " + entry.reason),
        el("p", entry.before),
      );
      if (entry.after) row.append(el("p", entry.after));
      details.append(row);
    }
    $("review").after(details);
  }
  renderChapter();
  $("reader").showModal();
}
function renderChapter() {
  $("passages").replaceChildren();
  const chapters = flagsOnly
    ? script.chapters
    : [script.chapters[Number($("chapter").value)]];
  if (flagsOnly && !chapters.some((c) => c.blocks.some((b) => b.review))) {
    $("passages").append(el("p", "All flagged passages have been checked."));
  }
  for (const c of chapters)
    for (const b of c.blocks) {
      if (flagsOnly && !b.review) continue;
      const section = el("section");
      section.className = b.review ? "passage needs-review" : "passage";
      if (b.review) section.append(el("strong", b.review));
      section.append(
        el(
          "small",
          [b.source, b.role, b.delivery, b.gap >= 0.6 ? "section pause" : ""]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      const field = el("textarea");
      field.value = b.text;
      field.setAttribute("aria-label", "Passage text · " + b.source);
      field.readOnly = reading.status === "working";
      section.append(field);
      if (!field.readOnly)
        section.append(
          action(b.review ? "Confirm passage" : "Save passage", async () => {
            const value = field.value.trim();
            if (!value) throw Error("Enter passage text.");
            if (b.chapterHeading) {
              if (script.title === c.title) script.title = value;
              c.title = value;
              $("chapter").options[script.chapters.indexOf(c)].textContent =
                value;
            }
            const textChanged = b.text !== value;
            b.text = value;
            delete b.review;
            b.reviewed = true;
            await edit(reading, script, textChanged);
            if (textChanged)
              for (const ending of ["/book", "/preview"]) {
                const key = reading.id + ending;
                if (urls.has(key)) {
                  URL.revokeObjectURL(urls.get(key));
                  urls.delete(key);
                }
              }
            reading = await get("jobs", reading.id);
            renderChapter();
            await refresh();
          }),
        );
      $("passages").append(section);
    }
}
$("chapter").onchange = renderChapter;
$("close").onclick = () => $("reader").close();
let creating = false;
let initialized = false;
function updateCreate() {
  const chosen =
    mode === "file"
      ? source || $("pasteText").value.trim()
      : $("url").value.trim();
  $("make").disabled = !initialized || creating || !chosen;
}
$("url").addEventListener("input", updateCreate);
$("pasteText").addEventListener("input", updateCreate);
function switchTab(next) {
  mode = next;
  updateCreate();
  $("pasteBox").hidden = next !== "file";
  $("drop").hidden = next !== "file";
  $("urlPanel").hidden = next !== "url";
  for (const k of ["file", "url"]) {
    $(k + "Tab").classList.toggle("on", next === k);
    $(k + "Tab").setAttribute("aria-pressed", String(next === k));
  }
}
$("fileTab").onclick = () => switchTab("file");
$("urlTab").onclick = () => switchTab("url");
function select(file) {
  if (file) {
    source = file;
    $("pasteText").value = "";
    $("drop").querySelector("strong").textContent = file.name;
    $("drop").querySelector("span").textContent =
      "Ready to start · click Create audiobook";
    $("error").textContent = "";
    updateCreate();
  }
}
$("file").onchange = () => select($("file").files[0]);
$("drop").onkeydown = (e) => {
  if ([" ", "Enter"].includes(e.key)) {
    e.preventDefault();
    $("file").click();
  }
};
for (const name of ["dragover", "dragleave", "drop"])
  $("drop").addEventListener(name, (e) => {
    e.preventDefault();
    $("drop").classList.toggle("hover", name === "dragover");
    if (name === "drop" && e.dataTransfer.files[0]) {
      select(e.dataTransfer.files[0]);
    }
  });
// Dropping outside the box should also stage the file, including over the Create button.
for (const event of ["dragover", "drop"]) {
  document.addEventListener(event, (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    if (event !== "drop" || $("drop").contains(e.target) || $("reader").open)
      return;
    const file = e.dataTransfer.files[0];
    if (file) {
      switchTab("file");
      select(file);
    }
  });
}
// Submit events (including implicit Enter and requestSubmit) do not start work.
$("job").onsubmit = (event) => event.preventDefault();
$("make").onclick = async () => {
  if ($("make").disabled || creating) return;
  if (mode === "url" && !$("url").reportValidity()) return;
  $("error").textContent = "";
  try {
    const pasted = $("pasteText").value.trim();
    let input =
      mode === "file"
        ? pasted
          ? new File([pasted], "Pasted reading.md", { type: "text/markdown" })
          : source
        : $("url").value.trim();
    if (!input) throw Error("Choose a document or paste an article address.");
    if (input.size > 128 * 1024 ** 2)
      throw Error("Choose a file smaller than 128 MB.");
    const settings = {
      voice: $("voice").value,
      speed: Number($("speed").value),
      ai: $("ai").checked,
      notes: $("notes").checked,
      onlineCover: $("online-cover").checked,
      cpuBudget: Number($("cpu-budget").value),
    };
    localStorage.setItem("folio.browser.settings", JSON.stringify(settings));
    creating = true;
    updateCreate();
    const id = await create(input, settings);
    await startCreatedBook(id);
  } catch (err) {
    rejected(err);
  } finally {
    creating = false;
    updateCreate();
  }
};
let modelNoticePending = false,
  modelsCached = false;
async function updateModelNotice() {
  if (modelNoticePending || modelsCached || !("caches" in globalThis)) return;
  modelNoticePending = true;
  try {
    if (!(await caches.has("folio-models-v1"))) return;
    const cache = await caches.open("folio-models-v1");
    const keys = new Set((await cache.keys()).map((r) => r.url));
    modelsCached = keys.has(assets.language) && keys.has(assets.projector);
    if (!modelsCached && keys.has(assets.language))
      $("ai-assets").textContent =
        "Text model downloaded · page images add 365 MB.";
    if (modelsCached)
      $("ai-assets").textContent = "Models downloaded · runs on your device.";
  } catch {
  } finally {
    modelNoticePending = false;
  }
}
async function init() {
  await localAssets();
  await updateModelNotice();
  const voiceStatus = $("voice-assets");
  if (voiceStatus)
    voiceStatus.textContent = (await hasSpeechGraph().catch(() => false))
      ? "Voice model saved in this browser."
      : "Voice model downloads on first narration (92 MB).";
  for (const [name, id] of [
    ["Heart · American", "af_heart"],
    ["Emma · British", "bf_emma"],
    ["George · British", "bm_george"],
    ["Michael · American", "am_michael"],
  ])
    $("voice").add(new Option(name, id));
  const prefs = JSON.parse(
    localStorage.getItem("folio.browser.settings") || "{}",
  );
  const budget = $("cpu-budget");
  budget.value = String(computeBudget(prefs.cpuBudget).percent);
  const showBudget = () => {
    const { cores, threads, workers } = computeBudget(budget.value);
    $("budget-detail").textContent =
      "Bonsai can use " + threads + " of " + cores + " available CPU thread" +
      (cores === 1 ? "" : "s") +
      " · " +
      workers +
      " narration worker" +
      (workers === 1 ? "" : "s") +
      " available. Narration adjusts to measured speed.";
  };
  budget.onchange = () => {
    showBudget();
    const saved = JSON.parse(
      localStorage.getItem("folio.browser.settings") || "{}",
    );
    saved.cpuBudget = Number(budget.value);
    localStorage.setItem("folio.browser.settings", JSON.stringify(saved));
  };
  showBudget();
  if (prefs.voice) $("voice").value = prefs.voice;
  if (prefs.speed) $("speed").value = String(prefs.speed);
  $("online-cover").checked = !!prefs.onlineCover;
  if (typeof prefs.ai === "boolean") $("ai").checked = prefs.ai;
  if (typeof prefs.notes === "boolean") $("notes").checked = prefs.notes;
  $("engine").closest("label").hidden = true;
  for (const job of await list())
    if (["ready", "working"].includes(job.status)) {
      const mark = async (lock) => {
        if (lock) {
          job.status = "paused";
          job.stage = "Ready to resume";
          await writeBook(job.id, [["jobs", job.id, job]]).catch((e) => {
            if (e.name !== "AbortError") throw e;
          });
        }
      };
      if (navigator.locks)
        await navigator.locks.request(
          "folio-job-" + job.id,
          { ifAvailable: true },
          mark,
        );
      else await mark(true);
    }
  if (!(await list()).length)
    $("library").append($("empty").content.cloneNode(true));
  initialized = true;
  updateCreate();
  await refresh();
  // A legacy review job was already started by the user. Continue it through
  // automatic cleanup once, leaving new drops and explicitly paused jobs idle.
  for (const job of await list())
    if (job.status === "review") start(job.id, jobChanged)?.catch(rejected);
}
init().catch(rejected);

if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("./offline.js").catch(() => {});
