// Append an ID3 attached-picture frame. Blob slicing leaves the MP3 audio and
// chapter frames intact, including on previously rendered, book-length files.
export async function embedCover(mp3, jpeg) {
  const header = new Uint8Array(await mp3.slice(0, 10).arrayBuffer());
  const tagged = header[0] === 73 && header[1] === 68 && header[2] === 51;
  const version = tagged ? header[3] : 3;
  if (tagged && (![3, 4].includes(version) || header[5] !== 0))
    throw Error("Unsupported MP3 metadata.");
  const oldSize = tagged
    ? header.slice(6, 10).reduce((n, b) => n * 128 + b, 0)
    : 0;
  if (tagged && oldSize + 10 > mp3.size)
    throw Error("Incomplete MP3 metadata.");
  const synchsafe = (size) => [
    size >>> 21,
    (size >>> 14) & 127,
    (size >>> 7) & 127,
    size & 127,
  ];
  // Latin-1 encoding, JPEG MIME, front cover (type 3), empty description.
  const description = new Uint8Array([
    0,
    ...new TextEncoder().encode("image/jpeg"),
    0,
    3,
    0,
  ]);
  const frameSize = description.length + jpeg.size;
  const frame = new Uint8Array(10);
  frame.set([65, 80, 73, 67]);
  if (version === 4) frame.set(synchsafe(frameSize), 4);
  else new DataView(frame.buffer).setUint32(4, frameSize);
  const total = oldSize + frame.byteLength + frameSize;
  if (total > 0x0fffffff) throw Error("Cover exceeds the MP3 metadata limit.");
  const prefix = new Uint8Array([
    73,
    68,
    51,
    version,
    0,
    0,
    ...synchsafe(total),
  ]);
  // Insert before existing frames, because ID3 padding terminates the frame list.
  return new Blob(
    [prefix, frame, description, jpeg, mp3.slice(tagged ? 10 : 0)],
    { type: "audio/mpeg" },
  );
}
