import test from "node:test";
import assert from "node:assert/strict";
import { isbnFrom } from "../browser/covers.mjs";
import { embedCover } from "../browser/mp3-cover.mjs";

test("cover lookup accepts edition identifiers and checks their check digits", () => {
  assert.equal(isbnFrom("ISBN-13: 978-0-385-47257-9"), "9780385472579");
  assert.equal(isbnFrom("urn:isbn:0385472579", true), "0385472579");
  assert.equal(isbnFrom("ISBN 0-8044-2957-X"), "080442957X");
  assert.equal(isbnFrom("ISBN 978-0-385-47257-8"), "");
  assert.equal(isbnFrom("Model 9780385472579"), "");
});

test("adding a front cover preserves existing MP3 chapters, padding and audio bytes", async () => {
  const chapter = new TextEncoder().encode("CHAP");
  const oldTag = new Uint8Array(45);
  oldTag.set(chapter);
  const audio = new Uint8Array([255, 251, 0, 1, 2, 3, 4]);
  for (const version of [3, 4]) {
    const mp3 = new Blob([
      new Uint8Array([73, 68, 51, version, 0, 0, 0, 0, 0, oldTag.length]),
      oldTag,
      audio,
    ]);
    const jpeg = new Uint8Array(195);
    jpeg.set([255, 216, 255]);
    const tagged = await embedCover(mp3, new Blob([jpeg]));
    const bytes = new Uint8Array(await tagged.arrayBuffer());
    assert.equal(tagged.type, "audio/mpeg");
    assert.equal(new TextDecoder().decode(bytes.slice(10, 14)), "APIC");
    const n = bytes.slice(6, 10).reduce((a, b) => 128 * a + b, 0);
    const payload =
      version === 4
        ? bytes.slice(14, 18).reduce((a, b) => 128 * a + b, 0)
        : new DataView(bytes.buffer).getUint32(14);
    assert.equal(bytes[32], 3);
    assert.deepEqual(bytes.slice(20 + payload, 10 + n), oldTag);
    assert.deepEqual(bytes.slice(10 + n), audio);
  }
});
