const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
let mode = "file",
  selected = null,
  editing = null,
  script = null,
  states = new Map(),
  refreshing = false;
const prefs = JSON.parse(localStorage.getItem("folio.preferences") || "{}");
async function api(url, opts = {}) {
  const r = await fetch(url, opts);
  if (!r.ok) {
    let msg = r.statusText;
    try {
      msg = (await r.json()).error || msg;
    } catch {}
    throw Error(msg);
  }
  return r.json();
}
function fail(e) {
  $("error").textContent = e.message;
}
let creating = false;
let initialized = false;
function updateCreate() {
  const chosen = mode === "file" ? selected : $("url").value.trim();
  $("make").disabled = !initialized || creating || !chosen;
}
$("url").addEventListener("input", updateCreate);
function tab(which) {
  mode = which;
  updateCreate();
  $("drop").hidden = which !== "file";
  $("urlPanel").hidden = which !== "url";
  for (const k of ["file", "url"]) {
    $(k + "Tab").classList.toggle("on", which === k);
    $(k + "Tab").setAttribute("aria-pressed", String(which === k));
  }
}
$("fileTab").onclick = () => tab("file");
$("urlTab").onclick = () => tab("url");
function choose(f) {
  if (f) {
    selected = f;
    $("drop").querySelector("strong").textContent = f.name;
    $("drop").querySelector("span").textContent =
      "Ready to start · click Create audiobook";
    $("error").textContent = "";
    updateCreate();
  }
}
$("file").onchange = () => choose($("file").files[0]);
$("drop").onkeydown = (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    $("file").click();
  }
};
for (const evt of ["dragover", "dragleave", "drop"])
  $("drop").addEventListener(evt, (e) => {
    e.preventDefault();
    $("drop").classList.toggle("hover", evt === "dragover");
    if (evt === "drop" && e.dataTransfer.files.length) {
      choose(e.dataTransfer.files[0]);
    }
  });
async function setup() {
  const o = await api("/api/options");
  for (const [v, n] of Object.entries(o.voices))
    $("voice").add(new Option(n, v));
  if (o.compact) $("engine").add(new Option("Kokoro · compact", "compact"));
  for (const k of ["voice", "speed", "engine"])
    if (prefs[k] && Array.from($(k).options).some((x) => x.value === prefs[k]))
      $(k).value = prefs[k];
  initialized = true;
  updateCreate();
  await refresh();
}
// Dropping outside the box should also stage the file, including over the Create button.
for (const event of ["dragover", "drop"]) {
  document.addEventListener(event, (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    if (event !== "drop" || $("drop").contains(e.target) || $("reader").open)
      return;
    const file = e.dataTransfer.files[0];
    if (file) {
      tab("file");
      choose(file);
    }
  });
}
// Submit events (including implicit Enter and requestSubmit) do not start work.
$("job").onsubmit = (event) => event.preventDefault();
$("make").onclick = async () => {
  if ($("make").disabled || creating) return;
  if (mode === "url" && !$("url").reportValidity()) return;
  $("error").textContent = "";
  const f = new FormData();
  if (mode === "file") {
    if (!selected) {
      fail(Error("Choose a document first."));
      return;
    }
    f.set("file", selected);
  } else {
    if (!$("url").value.trim()) {
      fail(Error("Paste an article URL first."));
      return;
    }
    f.set("url", $("url").value.trim());
  }
  for (const k of ["voice", "speed", "engine"]) {
    f.set(k, $(k).value);
    prefs[k] = $(k).value;
  }
  for (const k of ["ai", "notes"]) f.set(k, String($(k).checked));
  localStorage.setItem("folio.preferences", JSON.stringify(prefs));
  creating = true;
  updateCreate();
  try {
    await api("/api/jobs", {
      method: "POST",
      headers: { "X-Folio": "studio" },
      body: f,
    });
    await refresh();
  } catch (e) {
    fail(e);
  } finally {
    creating = false;
    updateCreate();
  }
};
function button(text, fn) {
  const b = el("button", text);
  b.onclick = () => Promise.resolve(fn()).catch(fail);
  return b;
}
function link(text, href) {
  const a = el("a", text);
  a.href = href;
  return a;
}
function render(s) {
  const id = s.id,
    base = "/api/jobs/" + id,
    box = el("article", undefined, "book");
  box.dataset.id = id;
  box.append(
    el("h3", s.title),
    el("p", s.stage, s.state === "done" ? "status done" : "status"),
  );
  if (s.state === "working" || s.state === "queued") {
    const meter = el("progress");
    meter.max = 100;
    meter.value = s.percent;
    box.append(meter);
  }
  if (s.error) box.append(el("p", s.error, "warn"));
  if (s.warnings?.length) {
    const w = el("details");
    w.append(el("summary", s.warnings.length + " reading notes"));
    s.warnings.forEach((x) => w.append(el("p", x, "warn")));
    box.append(w);
  }
  const audio = s.state === "done" ? "audio" : s.preview ? "preview" : null;
  if (audio) {
    const a = el("audio");
    a.controls = true;
    a.preload = "none";
    a.src = base + "/files/" + audio;
    const label = s.state === "done" ? "Finished audiobook" : "Audio preview";
    a.setAttribute("aria-label", label);
    box.append(el("small", label), a);
  }
  const actions = el("div", undefined, "actions");
  if (s.state === "done")
    actions.append(
      link("Save M4B", base + "/files/audio?save=1"),
      link("Chapter MP3s", base + "/files/chapters?save=1"),
      button("Show in folder", () =>
        api(base + "/folder", {
          method: "POST",
          headers: { "X-Folio": "studio" },
        }),
      ),
    );
  if (["paused", "error"].includes(s.state))
    actions.append(
      button(
        s.stage === "Reading script ready" ? "Narrate book" : "Resume",
        async () => {
          await api(base + "/resume", {
            method: "POST",
            headers: { "X-Folio": "studio" },
          });
          await refresh();
        },
      ),
    );
  if (["working", "queued"].includes(s.state))
    actions.append(
      button("Pause", async () => {
        await api(base + "/pause", {
          method: "POST",
          headers: { "X-Folio": "studio" },
        });
        await refresh();
      }),
    );
  if (s.metrics) {
    actions.append(
      button("Narration text", () => openScript(s)),
      link("Transcript", base + "/files/text?save=1"),
    );
  }
  box.append(actions);
  return box;
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const rows = await api("/api/jobs");
    $("count").textContent = String(rows.length).padStart(2, "0");
    const list = $("library");
    if (!rows.length) {
      if (!list.firstChild) list.append($("empty").content.cloneNode(true));
      return;
    }
    list.querySelector(".empty")?.remove();
    for (const s of rows) {
      const old = list.querySelector('[data-id="' + s.id + '"]');
      const sig = JSON.stringify([
        s.stage,
        s.percent,
        s.state,
        s.preview,
        s.error,
        s.warnings?.length,
      ]);
      if (states.get(s.id) === sig) continue;
      states.set(s.id, sig);
      const now = render(s);
      if (old) {
        const a = old.querySelector("audio"),
          b = now.querySelector("audio");
        if (a && b && a.src === b.src) b.replaceWith(a);
        old.replaceWith(now);
      } else list.append(now);
    }
    rows.forEach((s, i) => {
      const n = list.querySelector('[data-id="' + s.id + '"]');
      if (list.children[i] !== n)
        list.insertBefore(n, list.children[i] || null);
    });
  } finally {
    refreshing = false;
  }
}
async function openScript(s) {
  editing = s;
  script = await api("/api/jobs/" + s.id + "/files/script");
  $("chapter").replaceChildren();
  script.chapters.forEach((c, i) =>
    $("chapter").add(new Option(c.title, String(i))),
  );
  showChapter();
  $("reader").showModal();
}
function showChapter() {
  const i = Number($("chapter").value);
  $("passages").replaceChildren();
  script.chapters[i].blocks.forEach((b, j) => {
    const row = el("section", undefined, "passage");
    row.append(el("small", b.source + " · " + b.role));
    const pages = /^Page (\d+)(?:-(\d+))?$/.exec(b.source);
    if (pages) {
      for (const page of new Set(pages.slice(1).filter(Boolean))) {
        const source = link(
          "View page " + page,
          "/api/jobs/" + editing.id + "/page/" + page,
        );
        source.target = "_blank";
        source.rel = "noopener";
        row.append(source);
      }
    }
    const field = el("textarea");
    field.value = b.text;
    field.setAttribute("aria-label", "Passage " + (j + 1));
    const locked = ["working", "queued"].includes(editing.state);
    field.readOnly = locked;
    row.append(field);
    if (!locked)
      row.append(
        button("Save passage", async () => {
          await api("/api/jobs/" + editing.id + "/edit", {
            method: "POST",
            headers: {
              "X-Folio": "studio",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ chapter: i, block: j, text: field.value }),
          });
          b.text = field.value;
          await refresh();
        }),
      );
    $("passages").append(row);
  });
}
$("chapter").onchange = showChapter;
$("close").onclick = () => $("reader").close();
setup().catch(fail);
setInterval(() => refresh().catch(fail), 1800);
