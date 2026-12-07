let open;
function database() {
  if (!open)
    open = new Promise((resolve, reject) => {
      const request = indexedDB.open("folio-browser-studio", 1);
      request.onupgradeneeded = () => {
        for (const name of ["jobs", "sources", "scripts", "clips", "outputs"])
          request.result.createObjectStore(name);
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  return open;
}
async function action(store, mode, fn) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode),
      req = fn(tx.objectStore(store));
    let value;
    req.onsuccess = () => {
      value = req.result;
    };
    tx.oncomplete = () => resolve(value);
    tx.onabort = tx.onerror = () =>
      reject(tx.error || req.error || Error("Browser storage is unavailable."));
  });
}
export const get = (store, key) => action(store, "readonly", (s) => s.get(key));
export const put = (store, key, value) =>
  action(store, "readwrite", (s) => s.put(value, key));
export const list = () => action("jobs", "readonly", (s) => s.getAll());
export const remove = (store, key) =>
  action(store, "readwrite", (s) => s.delete(key));
export async function keyFor(parts) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(parts)),
  );
  return [...new Uint8Array(digest)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}

// Guard every converter write against removal in the same IndexedDB transaction.
// A slow model or another tab can finish after the user has emptied the shelf.
export async function writeBook(id, entries, creating = false) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const names = [...new Set(["jobs", ...entries.map(([name]) => name)])];
    const tx = db.transaction(names, "readwrite");
    function write() {
      for (const [name, key, value] of entries)
        tx.objectStore(name).put(value, key);
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error || new DOMException("Audiobook removed", "AbortError"));
    if (creating) write();
    else {
      const exists = tx.objectStore("jobs").getKey(id);
      exists.onsuccess = () =>
        exists.result === undefined ? tx.abort() : write();
    }
  });
}
export async function deleteBooks(ids) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ["jobs", "sources", "scripts", "outputs", "clips"],
      "readwrite",
    );
    for (const id of ids) {
      for (const name of ["jobs", "sources", "scripts"])
        tx.objectStore(name).delete(id);
      tx.objectStore("outputs").delete(
        IDBKeyRange.bound(id + "/", id + "/\uffff"),
      );
    }
    const count = tx.objectStore("jobs").count();
    count.onsuccess = () => {
      if (!count.result) tx.objectStore("clips").clear();
    };
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || Error("Could not remove audiobook."));
  });
}
